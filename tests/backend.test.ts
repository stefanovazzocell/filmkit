import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { CancelledError, FujiCamera } from '../src/ptp/session.ts'
import { FujiProp } from '../src/ptp/constants.ts'
import {
  NATIVE_BACKUP_MAGIC,
  NATIVE_BACKUP_OBJECT_FORMAT,
  NATIVE_BACKUP_OBJECT_INFO_SIZE,
  buildNativeBackupObjectInfo,
  parseNativeBackupHeader,
} from '../src/ptp/native-backup.ts'
import { D185Idx, D185_STANDARD_SIZE, readD185Param } from '../src/profile/d185.ts'
import { FilmSim, encodeTone } from '../src/profile/enums.ts'
import { packU16 } from '../src/util/binary.ts'

/** Create a synthetic 629-byte d185 base profile for an X-T5 (FA179502). */
function makeBaseProfile(): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(D185_STANDARD_SIZE)
  const view = new DataView(buf.buffer)
  view.setUint16(0, 29, true)
  const iop = 'FA179502'
  buf[2] = iop.length
  for (let i = 0; i < iop.length; i++) view.setUint16(3 + i * 2, iop.charCodeAt(i), true)
  view.setInt32(0x201 + D185Idx.DynamicRange * 4, 200, true)
  return buf
}

/**
 * Create a FujiCamera with stubbed private PTP hooks so we can test
 * CameraBackend.convert, convertBatch, queue serialization/cancellation,
 * and getBatteryLevel cleanly in Node.js.
 */
function createTestableCamera(opts: {
  readPropImpl?: (propId: number) => Promise<{ id: number; name: string; bytes: Uint8Array; value: number | string } | null>
  supportedProps?: number[]
  delayMs?: number
} = {}) {
  const cam = new FujiCamera(() => {})
  if (opts.supportedProps) {
    cam.supportedProperties = new Set(opts.supportedProps)
  }

  let sendRafCount = 0
  const seenProfiles: Uint8Array[] = []
  const baseProfile = makeBaseProfile()
  const fakeJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
  const tick = () => (opts.delayMs ? new Promise<void>(r => setTimeout(r, opts.delayMs)) : Promise.resolve())

  const hooks = cam as unknown as Record<string, unknown>
  hooks.sendRaf = async () => { await tick(); sendRafCount++ }
  hooks.getProfile = async () => baseProfile
  hooks.deleteStaleHandles = async () => {}
  hooks.setProfile = async (profile: Uint8Array<ArrayBuffer>) => { seenProfiles.push(new Uint8Array(profile)) }
  hooks.triggerConversion = async () => { await tick() }
  hooks.waitForResult = async () => fakeJpeg

  if (opts.readPropImpl) {
    hooks.readProp = opts.readPropImpl
  }

  return {
    cam,
    fakeJpeg,
    baseProfile,
    getSendRafCount: () => sendRafCount,
    seenProfiles,
  }
}

describe('CameraBackend.convert & convertBatch (ptp/session.ts)', () => {
  it('uploads RAF on first convert, skips re-upload for same rafId, and re-uploads on new rafId', async () => {
    const { cam, fakeJpeg, getSendRafCount, seenProfiles } = createTestableCamera()
    const raf = new Uint8Array(64).buffer

    const res1 = await cam.convert({
      raf,
      rafId: 'DSCF0001.RAF:64',
      params: { filmSimulation: FilmSim.ClassicNeg, highlightTone: -2 },
    })
    assert.deepEqual(res1.image, fakeJpeg)
    assert.ok(res1.baseProfile)
    assert.equal(getSendRafCount(), 1)
    assert.equal(readD185Param(seenProfiles[0]!, D185Idx.FilmSimulation), FilmSim.ClassicNeg)
    assert.equal(readD185Param(seenProfiles[0]!, D185Idx.HighlightTone), -20)

    // Second convert with same rafId skips sendRaf
    const res2 = await cam.convert({
      raf,
      rafId: 'DSCF0001.RAF:64',
      params: { filmSimulation: FilmSim.Acros },
    })
    assert.deepEqual(res2.image, fakeJpeg)
    assert.equal(getSendRafCount(), 1)
    assert.equal(readD185Param(seenProfiles[1]!, D185Idx.FilmSimulation), FilmSim.Acros)

    // Third convert with different rafId re-uploads and standardizes undefined params to 629B
    await cam.convert({
      raf,
      rafId: 'DSCF0002.RAF:64',
    })
    assert.equal(getSendRafCount(), 2)
    assert.equal(seenProfiles[2]!.length, D185_STANDARD_SIZE)
  })

  it('deduplicates concurrent convert() uploads for the same rafId inside the queue', async () => {
    const { cam, getSendRafCount } = createTestableCamera({ delayMs: 5 })
    const raf = new Uint8Array(64).buffer

    const [r1, r2] = await Promise.all([
      cam.convert({ raf, rafId: 'SAME.RAF:64', params: { color: 1 }, options: { cancellable: false } }),
      cam.convert({ raf, rafId: 'SAME.RAF:64', params: { color: 2 }, options: { cancellable: false } }),
    ])
    assert.ok(r1.image.length > 0 && r2.image.length > 0)
    assert.equal(getSendRafCount(), 1)
  })

  it('cancels superseded queued renders/loads with CancelledError (latest-wins)', async () => {
    const { cam } = createTestableCamera({ delayMs: 10 })
    const raf = new Uint8Array(64).buffer
    await cam.convert({ raf, rafId: 'INIT.RAF:64', options: { cancellable: false } })

    const p1 = cam.convert({ params: { color: 1 }, options: { cancellable: true } })
    const p2 = cam.convert({ params: { color: 2 }, options: { cancellable: true } })
    const p3 = cam.convert({ params: { color: 3 }, options: { cancellable: true } })

    const settled = await Promise.allSettled([p1, p2, p3])
    assert.equal(settled[0]!.status, 'fulfilled') // already running
    assert.equal(settled[1]!.status, 'rejected')  // superseded in queue
    assert.ok((settled[1] as PromiseRejectedResult).reason instanceof CancelledError)
    assert.equal(settled[2]!.status, 'fulfilled') // latest wins
  })

  it('throws if convert() is called without req.raf before any RAF is loaded', async () => {
    const { cam } = createTestableCamera()
    await assert.rejects(() => cam.convert({ params: { color: 1 } }), /No RAF loaded/)
  })

  it('convertBatch yields sequential responses and stops early on AbortSignal', async () => {
    const { cam, getSendRafCount } = createTestableCamera()
    const raf = new Uint8Array(32).buffer
    const ac = new AbortController()

    const results: Uint8Array[] = []
    for await (const res of cam.convertBatch(
      [
        { raf, rafId: 'a:32', params: { color: 1 } },
        { raf, rafId: 'b:32', params: { color: 2 } },
        { raf, rafId: 'c:32', params: { color: 3 } },
      ],
      ac.signal,
    )) {
      results.push(res.image)
      if (results.length === 2) ac.abort()
    }

    assert.equal(results.length, 2)
    assert.equal(getSendRafCount(), 2)
  })
})

describe('CameraBackend.getBatteryLevel (ptp/session.ts)', () => {
  it('prefers Fuji 0xD36B BatteryInfo2 CSV string over 0x5001 BatteryLevel and ignores raw 0xD36A enum', async () => {
    const { cam: camBoth } = createTestableCamera({
      supportedProps: [FujiProp.BatteryLevel, FujiProp.BatteryInfo1, FujiProp.BatteryInfo2],
      readPropImpl: async (id) => {
        if (id === FujiProp.BatteryInfo2) {
          return { id, name: 'BatteryInfo2', bytes: new Uint8Array(0), value: '75,0,0' }
        }
        if (id === FujiProp.BatteryInfo1) {
          return { id, name: 'BatteryInfo1', bytes: new Uint8Array([11]), value: 11 }
        }
        return { id, name: 'BatteryLevel', bytes: new Uint8Array([3]), value: 3 }
      },
    })
    assert.equal(await camBoth.getBatteryLevel(), 75)

    const { cam: camFallback } = createTestableCamera({
      supportedProps: [FujiProp.BatteryLevel],
      readPropImpl: async (id) =>
        id === FujiProp.BatteryLevel
          ? { id, name: 'BatteryLevel', bytes: new Uint8Array([80]), value: 80 }
          : null,
    })
    assert.equal(await camFallback.getBatteryLevel(), 80)

    // Raw 0xD36A (e.g. 11) alone should not be reported as 11%
    const { cam: camInfo1Only } = createTestableCamera({
      supportedProps: [FujiProp.BatteryInfo1],
      readPropImpl: async (id) => ({ id, name: 'BatteryInfo1', bytes: new Uint8Array([11]), value: 11 }),
    })
    assert.equal(await camInfo1Only.getBatteryLevel(), null)
  })

  it('returns null when unsupported or out of 0..100 range', async () => {
    const { cam: camUnsupported } = createTestableCamera({
      supportedProps: [FujiProp.RawConvProfile],
      readPropImpl: async () => { throw new Error('should not be called') },
    })
    assert.equal(await camUnsupported.getBatteryLevel(), null)

    const { cam: camOutOfRange } = createTestableCamera({
      supportedProps: [FujiProp.BatteryLevel],
      readPropImpl: async (id) => ({ id, name: 'BatteryLevel', bytes: new Uint8Array(0), value: 255 }),
    })
    assert.equal(await camOutOfRange.getBatteryLevel(), null)
  })
})

describe('Native FUJIFILMX-BACKUP header validation & ObjectInfo (ptp/native-backup.ts)', () => {
  function makeValidBackup(model: string, payloadLen = 64): Uint8Array {
    const buf = new Uint8Array(0xA8 + payloadLen)
    const enc = new TextEncoder()
    buf.set(enc.encode(NATIVE_BACKUP_MAGIC), 0)
    buf.set(enc.encode('0100'), 0x10)
    buf.set(enc.encode(model), 0x14)
    const view = new DataView(buf.buffer)
    view.setUint32(0x98, 0xA8, true)
    view.setUint32(0xA0, payloadLen, true)
    return buf
  }

  it('parses valid FUJIFILMX-BACKUP header and rejects invalid magic or truncated files', () => {
    const valid = makeValidBackup('X-T5', 1024)
    const parsed = parseNativeBackupHeader(valid)
    assert.equal(parsed.ok, true)
    if (parsed.ok) {
      assert.equal(parsed.model, 'X-T5')
      assert.equal(parsed.version, '0100')
      assert.equal(parsed.size, 0xA8 + 1024)
    }

    const shortRes = parseNativeBackupHeader(new Uint8Array(10))
    assert.equal(shortRes.ok, false)
    if (!shortRes.ok) assert.ok(!shortRes.error.includes('FUJIFILMX-BACKUP'))

    const badMagic = makeValidBackup('X-T5', 64)
    badMagic[0] = 0x00
    const badMagicRes = parseNativeBackupHeader(badMagic)
    assert.equal(badMagicRes.ok, false)
    if (!badMagicRes.ok) {
      assert.equal(badMagicRes.error, 'This file is not a valid Fujifilm camera backup (.dat).')
    }

    const truncated = valid.slice(0, valid.length - 4)
    const truncatedRes = parseNativeBackupHeader(truncated)
    assert.equal(truncatedRes.ok, false)
    if (!truncatedRes.ok) assert.ok(!truncatedRes.error.includes('payload size mismatch'))
  })

  it('builds exact 1076-byte ObjectInfo with format 0x5000 and file length', () => {
    const oi = buildNativeBackupObjectInfo(70524)
    assert.equal(oi.length, NATIVE_BACKUP_OBJECT_INFO_SIZE)
    const view = new DataView(oi.buffer)
    assert.equal(view.getUint32(0, true), 0)
    assert.equal(view.getUint16(4, true), NATIVE_BACKUP_OBJECT_FORMAT)
    assert.equal(view.getUint16(6, true), 0)
    assert.equal(view.getUint32(8, true), 70524)
  })
})

describe('FujiCamera.writePreset timing & encodeTone', () => {
  it('waits 100 ms after slot select and 20 ms before each property write', async () => {
    const { cam } = createTestableCamera()
    const events: string[] = []
    const stored = new Map<number, { bytes: Uint8Array; value: number | string }>()

    const hooks = cam as unknown as Record<string, unknown>
    hooks.sleep = async (ms: number) => { events.push(`sleep:${ms}`) }
    hooks.writePropU16 = async (propId: number, val: number) => {
      events.push(`writeU16:0x${propId.toString(16)}`)
      stored.set(propId, { bytes: packU16(val), value: val })
      return true
    }
    hooks.writePropString = async (propId: number, val: string) => {
      events.push(`writeStr:0x${propId.toString(16)}`)
      stored.set(propId, { bytes: new Uint8Array(), value: val })
      return true
    }
    hooks.writePropRaw = async (propId: number, bytes: Uint8Array) => {
      events.push(`writeRaw:0x${propId.toString(16)}`)
      stored.set(propId, { bytes: new Uint8Array(bytes), value: 0 })
      return true
    }
    hooks.readProp = async (propId: number) => {
      const entry = stored.get(propId)
      if (!entry) return null
      return { id: propId, name: '', bytes: entry.bytes, value: entry.value }
    }

    const res = await cam.writePreset(7, 'Test', [
      { id: 0xD192, name: '', bytes: packU16(FilmSim.ClassicNeg), value: FilmSim.ClassicNeg },
      { id: 0xD191, name: '', bytes: packU16(0), value: 0 },
      { id: 0xD195, name: '', bytes: packU16(1), value: 1 },
    ])

    assert.equal(res.ok, true)
    assert.deepEqual(res.warnings, [])
    assert.deepEqual(events, [
      'writeU16:0xd18c',
      'sleep:100',
      'writeStr:0xd18d',
      'sleep:20',
      'writeRaw:0xd192',
      'sleep:20',
      'writeRaw:0xd191',
      'sleep:20',
      'writeRaw:0xd195',
    ])
  })

  it('encodeTone clamps to -2..+4 and rounds to half-steps (XP5) or whole steps (older)', () => {
    assert.equal(encodeTone(-4, true), -20)
    assert.equal(encodeTone(-1.5, true), -15)
    assert.equal(encodeTone(2.5, true), 25)
    assert.equal(encodeTone(5, true), 40)

    assert.equal(encodeTone(-4, false), -20)
    assert.equal(encodeTone(-1.5, false), -10)
    assert.equal(encodeTone(2.5, false), 30)
    assert.equal(encodeTone(5, false), 40)
  })
})
