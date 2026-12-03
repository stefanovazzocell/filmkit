import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { DRangePriority, FilmSim, GrainEffect, WBMode, NR_ENCODE, SLOT_DRP_AUTO, SLOT_DR_AUTO } from '../src/profile/enums.ts'
import { packI16, packPTPString, packU16 } from '../src/util/binary.ts'
import type { DeviceInfo } from '../src/ptp/session.ts'
import {
  EVIDENCE_SCHEMA,
  IMMEDIATE_QUALIFY_TIMING,
  QUALIFY_TEST_LOOK,
  SLOT_BLOCK_END,
  SLOT_BLOCK_START,
  SlotProp,
  bytesEqual,
  bytesToHex,
  decodeSlotValues,
  differences,
  encodeSlotWrites,
  equivalentReadBack,
  formatEvidenceJson,
  parseQualifyRecord,
  runUSBQualification,
  runUSBRestartCheck,
  sha256Hex,
  slotNameSafe,
  type QualifyCameraIO,
  type SlotBackup,
} from '../src/ptp/usb-qualify.ts'

function defaultSlotProps(filmSim: number = FilmSim.Provia, drp = 0, nr = 0): Map<number, Uint8Array> {
  const m = new Map<number, Uint8Array>()
  m.set(SlotProp.ImageSize, packU16(7))
  m.set(SlotProp.ImageQuality, packU16(2))
  m.set(SlotProp.DynamicRange, packU16(200))
  m.set(SlotProp.DRangePriority, packU16(drp))
  m.set(SlotProp.FilmSimulation, packU16(filmSim))
  m.set(SlotProp.MonoWarmCool, packI16(0))
  m.set(SlotProp.MonoMagentaGreen, packI16(0))
  m.set(SlotProp.Grain, packU16(1))
  m.set(SlotProp.ColorChrome, packU16(2))
  m.set(SlotProp.ColorChromeFxBlue, packU16(1))
  m.set(SlotProp.SmoothSkin, packU16(1))
  m.set(SlotProp.WhiteBalance, packU16(WBMode.Daylight))
  m.set(SlotProp.WBShiftR, packI16(1))
  m.set(SlotProp.WBShiftB, packI16(-2))
  m.set(SlotProp.Highlight, packI16(-5))
  m.set(SlotProp.Shadow, packI16(10))
  m.set(SlotProp.Color, packI16(20))
  m.set(SlotProp.Sharpness, packI16(0))
  m.set(SlotProp.HighISONR, packU16(NR_ENCODE[nr] ?? 0x2000))
  m.set(SlotProp.Clarity, packI16(0))
  m.set(SlotProp.LensModulationOptimiser, packU16(1))
  m.set(SlotProp.ColorSpace, packU16(1))
  return m
}

class FakePTPCamera implements QualifyCameraIO {
  model = 'X100VI'
  firmware = '1.32'
  serialNumber = '12345678'
  properties: number[] = [SlotProp.Slot, SlotProp.Name]
  slots = new Map<number, Map<number, Uint8Array>>()
  selectedSlot = 1

  reads: number[] = []
  writes: Array<{ slot: number; propId: number; bytes: Uint8Array }> = []
  nonCursorWriteTimestamps: number[] = []

  slotCount = 7
  ignoreWrites = new Set<number>()
  rejectProps = new Set<number>()
  rejectValues = new Map<number, Set<string>>()
  grainOffReadBackValue: number | null = null
  disconnectOnWrite: number | null = null
  unwrittenMutateOnLookWrite: { propId: number; bytes: Uint8Array } | null = null
  refuseMonoColorWithoutProvia = false

  private writeCount = 0

  constructor(slotCount = 7) {
    this.slotCount = slotCount
    for (let s = 1; s <= slotCount; s++) {
      const m = defaultSlotProps(s === slotCount ? FilmSim.ClassicNeg : FilmSim.Provia)
      m.set(SlotProp.Name, packPTPString(`Custom ${s}`))
      this.slots.set(s, m)
    }
    for (let id = SLOT_BLOCK_START; id <= SLOT_BLOCK_END; id++) {
      this.properties.push(id)
    }
  }

  snapshotHex(): Record<number, Record<number, string>> {
    const out: Record<number, Record<number, string>> = {}
    for (let s = 1; s <= this.slotCount; s++) {
      const slotMap = this.slots.get(s)!
      const entries: Record<number, string> = {}
      for (const [k, v] of slotMap.entries()) entries[k] = bytesToHex(v)
      out[s] = entries
    }
    return out
  }

  async getDeviceInfo(): Promise<DeviceInfo> {
    return {
      model: this.model,
      serialNumber: this.serialNumber,
      manufacturer: 'FUJIFILM',
      deviceVersion: this.firmware,
      properties: [...this.properties],
      operations: [0x1001, 0x1015, 0x1016],
    }
  }

  async readProp(propId: number): Promise<Uint8Array | null> {
    this.reads.push(propId)
    if (propId === SlotProp.Slot) return packU16(this.selectedSlot)
    const val = this.slots.get(this.selectedSlot)?.get(propId)
    return val ? new Uint8Array(val) : null
  }

  async writeProp(propId: number, bytes: Uint8Array): Promise<boolean> {
    this.writeCount += 1
    if (this.disconnectOnWrite !== null && this.writeCount >= this.disconnectOnWrite) {
      throw new Error('USB transfer error: device disconnected')
    }

    this.writes.push({ slot: this.selectedSlot, propId, bytes: new Uint8Array(bytes) })

    if (propId === SlotProp.Slot) {
      const slot = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(0, true)
      if (slot < 1 || slot > this.slotCount) return false
      this.selectedSlot = slot
      return true
    }

    this.nonCursorWriteTimestamps.push(this.writeCount)

    if (this.rejectProps.has(propId) || this.rejectValues.get(propId)?.has(bytesToHex(bytes))) {
      return false
    }

    if (this.ignoreWrites.has(propId)) {
      // Camera acknowledges OK, but does not apply the write.
      return true
    }

    const slotMap = this.slots.get(this.selectedSlot)!

    // Optional strict X100VI monochrome D19F behavior: camera refuses writing Color while mono sim is active
    if (this.refuseMonoColorWithoutProvia && propId === SlotProp.Color) {
      const simBytes = slotMap.get(SlotProp.FilmSimulation)
      const sim = simBytes ? new DataView(simBytes.buffer, simBytes.byteOffset, simBytes.byteLength).getUint16(0, true) : 1
      if (sim === FilmSim.Acros || sim === FilmSim.Monochrome) {
        return false
      }
    }

    if (
      propId === SlotProp.Grain &&
      this.grainOffReadBackValue !== null &&
      bytesEqual(bytes, packU16(1))
    ) {
      slotMap.set(propId, packU16(this.grainOffReadBackValue))
    } else {
      slotMap.set(propId, new Uint8Array(bytes))
    }

    if (this.unwrittenMutateOnLookWrite && propId === SlotProp.Clarity) {
      slotMap.set(this.unwrittenMutateOnLookWrite.propId, new Uint8Array(this.unwrittenMutateOnLookWrite.bytes))
    }

    return true
  }
}

describe('usb-qualify (fuji qualify-usb port)', () => {
  it('refuses unverified firmware without flag before any slot read, write, or keepBackup', async () => {
    const cam = new FakePTPCamera()
    let keepCalls = 0

    await assert.rejects(
      () => runUSBQualification(cam, {
        qualifyUnverifiedFirmware: false,
        host: 'test host',
        timing: IMMEDIATE_QUALIFY_TIMING,
        keepBackup: () => { keepCalls += 1 },
      }),
      /firmware 1\.32 is not verified for writes; read-only/,
    )

    assert.equal(cam.reads.length, 0)
    assert.equal(cam.writes.length, 0)
    assert.equal(keepCalls, 0)
  })

  it('runs the full bar on C7 with --qualify-unverified-firmware and produces exact evidence JSON', async () => {
    const cam = new FakePTPCamera()
    cam.firmware = 'Ver1.32'
    const original = cam.snapshotHex()

    let keptBackup: SlotBackup | null = null
    let keptJson = ''
    let writeCountAtKeep = -1

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'macOS (WebUSB)',
      date: '2026-10-16',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: (b, json) => {
        keptBackup = b
        keptJson = json
        writeCountAtKeep = cam.nonCursorWriteTimestamps.length
      },
    })

    const r = outcome.record
    assert.equal(outcome.ok, true)
    assert.equal(r.schema_version, EVIDENCE_SCHEMA)
    assert.equal(r.result, 'passed_current_session')
    assert.equal(r.model, 'X100VI')
    assert.equal(r.firmware, '1.32')
    assert.equal(r.profile, 'X100VI-1.32')
    assert.equal(r.target, 'C7')
    assert.equal(r.test_look, QUALIFY_TEST_LOOK.name)
    assert.equal(r.verified_before_run, false)
    assert.equal(r.supervised, true)
    assert.equal(r.tool, 'FilmKit Studio (WebUSB port of fuji qualify-usb)')
    assert.equal(r.operator, "the camera's owner, running FilmKit Studio USB qualification with the camera attached")
    assert.deepEqual(r.not_covered, [
      'other bodies',
      'values other than the test look',
      'photographs',
      'Bluetooth writes',
      'other host OSes and native ImageCaptureCore',
    ])
    assert.equal(r.backup_before_write, true)
    assert.equal(r.date, '2026-10-16')
    assert.equal(r.checks.write.result, 'passed')
    assert.equal(r.checks.readback.result, 'passed')
    assert.equal(r.checks.exact_restore.result, 'passed')
    assert.equal(r.checks.restart_persistence.result, 'not_run')
    assert.equal(r.restart_probe_sha256, undefined)

    // Backup barrier happened before any non-cursor write and captured C1–C7 + serial
    assert.ok(keptBackup !== null)
    assert.equal(writeCountAtKeep, 0)
    assert.equal(keptBackup!.slots.map(s => s.slot).join(','), '1,2,3,4,5,6,7')
    assert.equal(keptBackup!.serial, '12345678')
    assert.equal(keptBackup!.firmware, 'Ver1.32')
    assert.equal(r.backup_sha256, await sha256Hex(keptJson))

    // Only C7 ever received non-cursor writes, and all 7 slots end byte-for-byte identical
    const outsideC7 = cam.writes.filter(w => w.propId !== SlotProp.Slot && w.slot !== 7)
    assert.deepEqual(outsideC7, [])
    assert.deepEqual(cam.snapshotHex(), original)

    // Evidence JSON has sorted keys, exact check keys, and never leaks serial or slot bytes
    const json = formatEvidenceJson(r)
    assert.equal(json.includes('12345678'), false)
    assert.equal(json.includes('"restart_probe_sha256"'), false)
    const parsed = JSON.parse(json) as Record<string, unknown>
    const topKeys = Object.keys(parsed)
    assert.deepEqual(topKeys, [...topKeys].sort())
    assert.deepEqual(
      Object.keys(parsed.checks as Record<string, unknown>),
      ['exact_restore', 'readback', 'restart_persistence', 'write'],
    )
  })

  it('runs the same bar on verified firmware (X100VI 1.10) without the flag', async () => {
    const cam = new FakePTPCamera()
    cam.firmware = '1.10'
    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: false,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, true)
    assert.equal(outcome.record.result, 'passed_current_session')
    assert.equal(outcome.record.verified_before_run, true)
  })

  it('records readback failure when a write is ignored, still restores C7 cleanly', async () => {
    const cam = new FakePTPCamera()
    cam.slots.get(7)!.set(SlotProp.Highlight, packI16(0))
    cam.ignoreWrites.add(SlotProp.Highlight)
    const original = cam.snapshotHex()

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, false)
    assert.equal(outcome.record.result, 'not_qualified')
    assert.equal(outcome.record.checks.write.result, 'passed')
    assert.equal(outcome.record.checks.readback.result, 'failed')
    assert.ok(outcome.record.checks.readback.detail.includes('0xd19d'))
    assert.equal(outcome.record.checks.exact_restore.result, 'passed')
    assert.ok(outcome.record.next.includes('fuji restore <backup file> --slot 7 --qualify-unverified-firmware'))
    assert.deepEqual(cam.snapshotHex(), original)
  })

  it('fails readback if an unwritten property moves during the test look write', async () => {
    const cam = new FakePTPCamera()
    cam.unwrittenMutateOnLookWrite = { propId: SlotProp.ColorSpace, bytes: packU16(2) }

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, false)
    assert.equal(outcome.record.result, 'not_qualified')
    assert.equal(outcome.record.checks.readback.result, 'failed')
    assert.ok(outcome.record.checks.readback.detail.includes("0xd1a4 changed although the look doesn't write it"))
  })

  it('accepts Grain Off quirk (1 written -> 6 or 7 read back) during restore', async () => {
    const cam = new FakePTPCamera()
    cam.grainOffReadBackValue = 6
    // Real X100VI slots with Grain Off read back as 6 (Off-Small) or 7 (Off-Large); restore writes 1
    cam.slots.get(7)!.set(SlotProp.Grain, packU16(6))

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, true)
    assert.equal(outcome.record.result, 'passed_current_session')
    assert.equal(outcome.record.checks.exact_restore.result, 'passed')
  })

  it('restores monochrome C7 hidden color (via temporary Provia) and non-zero D-Range Priority', async () => {
    const cam = new FakePTPCamera()
    cam.refuseMonoColorWithoutProvia = true
    const monoProps = defaultSlotProps(FilmSim.Acros, 2 /* DR-P Strong */, -1)
    monoProps.set(SlotProp.Name, packPTPString('Acros Custom'))
    monoProps.set(SlotProp.Color, packI16(30))
    monoProps.set(SlotProp.ColorChrome, packU16(3))
    monoProps.set(SlotProp.WBShiftR, packI16(-4))
    cam.slots.set(7, monoProps)

    const original = cam.snapshotHex()
    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, true)
    assert.equal(outcome.record.result, 'passed_current_session')
    assert.equal(outcome.record.checks.exact_restore.result, 'passed')
    assert.deepEqual(cam.snapshotHex(), original)
  })

  it('records stopped failure without retrying when transport throws after writing begins', async () => {
    const cam = new FakePTPCamera()
    // 7 backup cursor moves + C7 select + C7 name + first prop write = 10
    cam.disconnectOnWrite = 10

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, false)
    assert.equal(outcome.record.result, 'not_qualified')
    assert.equal(outcome.record.checks.write.result, 'failed')
    assert.equal(outcome.record.checks.exact_restore.result, 'failed')
    assert.ok(outcome.record.checks.write.detail.startsWith('Stopped after writing may have begun'))
  })

  it('aborts before any non-cursor write when keepBackup throws', async () => {
    const cam = new FakePTPCamera()

    await assert.rejects(
      () => runUSBQualification(cam, {
        qualifyUnverifiedFirmware: true,
        host: 'test host',
        timing: IMMEDIATE_QUALIFY_TIMING,
        keepBackup: () => { throw new Error('disk full') },
      }),
      /disk full/,
    )

    assert.equal(cam.nonCursorWriteTimestamps.length, 0)
  })

  it('restartCheck passes across a power cycle, arms C7 then verifies and restores C7 to qualified', async () => {
    const cam = new FakePTPCamera()
    const original = cam.snapshotHex()
    let keptBackup!: SlotBackup
    let keptJson = ''

    const first = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: (b, json) => { keptBackup = b; keptJson = json },
    })

    // Run 1: arms C7 with the test look and leaves it there for power cycle
    const armed = await runUSBRestartCheck(cam, {
      record: first.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })
    assert.equal(armed.ok, true)
    assert.equal(armed.record.result, 'restart_pending')
    assert.ok(typeof armed.record.restart_probe_sha256 === 'string' && armed.record.restart_probe_sha256.length === 64)
    assert.equal(
      bytesToHex(cam.slots.get(7)!.get(SlotProp.Name)!),
      bytesToHex(packPTPString(QUALIFY_TEST_LOOK.name)),
    )

    // Run 2: after power cycle, verifies C7 still matches probe & C1–C6 match backup, restores C7
    const done = await runUSBRestartCheck(cam, {
      record: armed.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })
    const r = done.record
    assert.equal(done.ok, true)
    assert.equal(r.result, 'qualified')
    assert.equal(r.restart_probe_sha256, undefined)
    assert.equal(r.checks.restart_persistence.result, 'passed')
    assert.ok(r.checks.restart_persistence.detail.includes('still held the test look exactly as written'))
    assert.equal(r.checks.exact_restore.result, 'passed')
    assert.ok(r.checks.exact_restore.detail.includes('Re-confirmed after the restart check'))
    assert.ok(r.next.includes('https://github.com/maam00/fujikit/issues/new?template=add_camera.yml (docs/COMPATIBILITY.md)'))
    assert.deepEqual(cam.snapshotHex(), original)
    const outsideC7 = cam.writes.filter(w => w.propId !== SlotProp.Slot && w.slot !== 7)
    assert.deepEqual(outsideC7, [])
  })

  it('restartCheck fails when C7 loses the look over power cycle, but still restores C7', async () => {
    const cam = new FakePTPCamera()
    const original = cam.snapshotHex()
    let keptBackup!: SlotBackup
    let keptJson = ''

    const first = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: (b, json) => { keptBackup = b; keptJson = json },
    })

    const armed = await runUSBRestartCheck(cam, {
      record: first.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })

    // Simulate power cycle losing C7's write
    cam.slots.get(7)!.set(SlotProp.FilmSimulation, packU16(FilmSim.Velvia))

    const done = await runUSBRestartCheck(cam, {
      record: armed.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })
    assert.equal(done.ok, false)
    assert.equal(done.record.result, 'not_qualified')
    assert.equal(done.record.checks.restart_persistence.result, 'failed')
    assert.equal(done.record.checks.exact_restore.result, 'passed')
    assert.deepEqual(cam.snapshotHex(), original)
  })

  it('restartCheck binds strictly to backup SHA-256, flag, firmware, and camera state', async () => {
    const cam = new FakePTPCamera()
    let keptBackup!: SlotBackup
    let keptJson = ''

    const first = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: (b, json) => { keptBackup = b; keptJson = json },
    })

    const writesBefore = cam.writes.length

    // Mismatched backup SHA-256
    const otherBackup: SlotBackup = { ...keptBackup, serial: 'ANOTHER' }
    await assert.rejects(
      () => runUSBRestartCheck(cam, {
        record: first.record,
        backup: otherBackup,
        backupJson: JSON.stringify(otherBackup, null, 2),
        qualifyUnverifiedFirmware: true,
        timing: IMMEDIATE_QUALIFY_TIMING,
      }),
      /not the one the record was made with/,
    )

    // Missing unverified flag
    await assert.rejects(
      () => runUSBRestartCheck(cam, {
        record: first.record,
        backup: keptBackup,
        backupJson: keptJson,
        qualifyUnverifiedFirmware: false,
        timing: IMMEDIATE_QUALIFY_TIMING,
      }),
      /read-only/,
    )

    // Different firmware
    cam.firmware = '1.31'
    await assert.rejects(
      () => runUSBRestartCheck(cam, {
        record: first.record,
        backup: keptBackup,
        backupJson: keptJson,
        qualifyUnverifiedFirmware: true,
        timing: IMMEDIATE_QUALIFY_TIMING,
      }),
      /The record is for X100VI 1\.32; this camera is X100VI 1\.31/,
    )

    // Camera drifted from backup
    cam.firmware = '1.32'
    cam.slots.get(3)!.set(SlotProp.FilmSimulation, packU16(FilmSim.Astia))
    await assert.rejects(
      () => runUSBRestartCheck(cam, {
        record: first.record,
        backup: keptBackup,
        backupJson: keptJson,
        qualifyUnverifiedFirmware: true,
        timing: IMMEDIATE_QUALIFY_TIMING,
      }),
      /camera no longer matches the backup/,
    )

    // No non-cursor writes happened across all rejected attempts
    const newNonCursorWrites = cam.writes.slice(writesBefore).filter(w => w.propId !== SlotProp.Slot)
    assert.deepEqual(newNonCursorWrites, [])
  })

  it('encodes/decodes X-T5 4.32 slot edge cases (DR Auto, DR-P Auto, Grain 1/6/7, 3500K, ±18 mono, ±2..+4 tones, 25-char names)', () => {
    // Decode DR Auto (0xFFFF), DR-P Auto (0x8000), Grain Off-Large (7), 3500K, and Acros ±18
    const decoded = decodeSlotValues([
      { id: SlotProp.FilmSimulation, bytes: packU16(FilmSim.Acros) },
      { id: SlotProp.DynamicRange, bytes: packU16(SLOT_DR_AUTO) },
      { id: SlotProp.DRangePriority, bytes: packU16(SLOT_DRP_AUTO) },
      { id: SlotProp.Grain, bytes: packU16(7) },
      { id: SlotProp.WhiteBalance, bytes: packU16(WBMode.ColorTemp) },
      { id: SlotProp.ColorTemperature, bytes: packU16(3500) },
      { id: SlotProp.MonoWarmCool, bytes: packI16(180) },
      { id: SlotProp.MonoMagentaGreen, bytes: packI16(-180) },
      { id: SlotProp.Highlight, bytes: packI16(-40) },
    ])
    assert.equal(decoded.dynamicRange, 0)
    assert.equal(decoded.dRangePriority, DRangePriority.Auto)
    assert.equal(decoded.grainEffect, GrainEffect.Off)
    assert.equal(decoded.wbColorTemp, 3500)
    assert.equal(decoded.monoWC, 18)
    assert.equal(decoded.monoMG, -18)
    assert.equal(decoded.highlightTone, -2)

    // Encode with DR-P Auto skips DR/Highlight/Shadow; Acros omits D193/D194 (fujikit SlotEncoder.writeOrder parity) and skips D19F
    const drpAutoWrites = encodeSlotWrites({
      ...QUALIFY_TEST_LOOK.values,
      filmSimulation: FilmSim.Acros,
      dRangePriority: DRangePriority.Auto,
      monoWC: 0,
      monoMG: -18,
    })
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.DynamicRange), false)
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.Highlight), false)
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.Shadow), false)
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.Color), false)
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.MonoWarmCool), false)
    assert.equal(drpAutoWrites.some(w => w.propID === SlotProp.MonoMagentaGreen), false)
    const drpWrite = drpAutoWrites.find(w => w.propID === SlotProp.DRangePriority)!
    assert.ok(bytesEqual(drpWrite.bytes, packU16(SLOT_DRP_AUTO)))

    // Grain Off normalization across 1, 6, 7 in equivalentReadBack & differences
    assert.equal(equivalentReadBack(SlotProp.Grain, packU16(6), packU16(7)), true)
    assert.equal(equivalentReadBack(SlotProp.Grain, packU16(1), packU16(6)), true)
    assert.equal(equivalentReadBack(SlotProp.Grain, packU16(2), packU16(6)), false)
    assert.deepEqual(
      differences(
        [{ slot: 1, name: 'Test', props: [{ id: SlotProp.Grain, hex: '0600' }] }],
        [{ slot: 1, name: 'Test', props: [{ id: SlotProp.Grain, hex: '0700' }] }],
      ),
      [],
    )

    // Slot name length: default conservative 14, explicit 25 preserves full X-T5 25-char name
    assert.equal(slotNameSafe('Lab25CharsNameTest1234567'), 'Lab25CharsName')
    assert.equal(slotNameSafe('Lab25CharsNameTest1234567', 25), 'Lab25CharsNameTest1234567')
  })

  it('targets C4 dynamically on a 4-slot body (session + restart check) and rejects missing slots on known 7-slot bodies', async () => {
    const cam4 = new FakePTPCamera(4)
    cam4.model = 'X-S20'
    cam4.firmware = '2.10'
    const original = cam4.snapshotHex()
    let keptBackup!: SlotBackup
    let keptJson = ''

    const first = await runUSBQualification(cam4, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: (b, json) => { keptBackup = b; keptJson = json },
    })

    assert.equal(first.ok, true)
    assert.equal(first.record.target, 'C4')
    assert.equal(keptBackup.slots.length, 4)
    assert.ok(first.record.checks.exact_restore.detail.includes('all 4 slots'))
    assert.deepEqual(cam4.writes.filter(w => w.propId !== SlotProp.Slot && w.slot !== 4), [])
    assert.deepEqual(cam4.snapshotHex(), original)

    const armed = await runUSBRestartCheck(cam4, {
      record: first.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })
    assert.equal(armed.ok, true)
    assert.equal(armed.record.result, 'restart_pending')

    const done = await runUSBRestartCheck(cam4, {
      record: armed.record,
      backup: keptBackup,
      backupJson: keptJson,
      qualifyUnverifiedFirmware: true,
      timing: IMMEDIATE_QUALIFY_TIMING,
    })
    assert.equal(done.ok, true)
    assert.equal(done.record.result, 'qualified')
    assert.ok(done.record.checks.restart_persistence.detail.includes('C4 still held'))
    assert.ok(done.record.checks.restart_persistence.detail.includes('C1–C3'))
    assert.ok(done.record.checks.exact_restore.detail.includes('all 4 slots'))
    assert.deepEqual(cam4.snapshotHex(), original)

    // Known 7-slot body (X-T5) answering for only 4 slots must fail before writing anything
    const brokenXT5 = new FakePTPCamera(4)
    brokenXT5.model = 'X-T5'
    brokenXT5.firmware = '4.32'
    await assert.rejects(
      () => runUSBQualification(brokenXT5, {
        qualifyUnverifiedFirmware: true,
        host: 'test host',
        timing: IMMEDIATE_QUALIFY_TIMING,
        keepBackup: () => {},
      }),
      /X-T5 has 7 custom slots/,
    )
    assert.equal(brokenXT5.nonCursorWriteTimestamps.length, 0)
  })

  it('reports DR-P re-apply failure when restoring a slot with D-Range Priority enabled', async () => {
    const cam = new FakePTPCamera()
    cam.slots.get(7)!.set(SlotProp.DRangePriority, packU16(2))
    // Refuse re-applying Strong (0200), while still accepting temporary Off (0000)
    cam.rejectValues.set(SlotProp.DRangePriority, new Set(['0200']))

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    assert.equal(outcome.ok, false)
    assert.equal(outcome.record.result, 'not_qualified')
    assert.equal(outcome.record.checks.exact_restore.result, 'failed')
    assert.ok(outcome.record.checks.exact_restore.detail.includes("0xd191=0200 (the slot's own D-Range Priority)"))
  })

  it('runs --full enum coverage, skips Kelvin unless target slot is Kelvin, records refusals, and preserves coverage in parseQualifyRecord', async () => {
    const cam = new FakePTPCamera()
    // Simulate a body without Reala Ace (0x0014 -> LE "1400")
    cam.rejectValues.set(SlotProp.FilmSimulation, new Set(['1400']))
    const original = cam.snapshotHex()

    const outcome = await runUSBQualification(cam, {
      qualifyUnverifiedFirmware: true,
      full: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })

    const r = outcome.record
    assert.equal(outcome.ok, true)
    assert.equal(r.result, 'passed_current_session')
    assert.ok(r.coverage)
    assert.equal(r.coverage!.result, 'failed')
    assert.equal(r.coverage!.film_simulations.passed.length, 19)
    assert.equal(r.coverage!.film_simulations.failed.length, 1)
    assert.ok(r.coverage!.film_simulations.failed[0].startsWith('Reala Ace:'))
    assert.equal(r.coverage!.white_balances.passed.length, 8)
    assert.equal(r.coverage!.grain.passed.length, 5)
    assert.equal(r.coverage!.color_chrome.passed.length, 3)
    assert.equal(r.coverage!.color_chrome_fx_blue.passed.length, 3)
    assert.equal(r.coverage!.skipped.length, 1)
    assert.ok(r.coverage!.skipped[0].includes('Kelvin'))
    assert.ok(r.not_covered.includes('values other than the test look and those under coverage'))
    assert.deepEqual(cam.snapshotHex(), original)

    // parseQualifyRecord preserves coverage
    const reparsed = parseQualifyRecord(JSON.parse(formatEvidenceJson(r)))
    assert.ok(reparsed?.coverage)
    assert.deepEqual(reparsed!.coverage, r.coverage)

    // When target slot's original WB is Kelvin (0x8007), Kelvin 5600 is covered and nothing is skipped
    const camKelvin = new FakePTPCamera()
    camKelvin.slots.get(7)!.set(SlotProp.WhiteBalance, packU16(WBMode.ColorTemp))
    camKelvin.slots.get(7)!.set(SlotProp.ColorTemperature, packU16(4800))
    const origKelvin = camKelvin.snapshotHex()

    const kelvinOutcome = await runUSBQualification(camKelvin, {
      qualifyUnverifiedFirmware: true,
      full: true,
      host: 'test host',
      timing: IMMEDIATE_QUALIFY_TIMING,
      keepBackup: () => {},
    })
    assert.equal(kelvinOutcome.ok, true)
    assert.equal(kelvinOutcome.record.coverage?.result, 'passed')
    assert.equal(kelvinOutcome.record.coverage?.white_balances.passed.length, 9)
    assert.ok(kelvinOutcome.record.coverage?.white_balances.passed.includes('Kelvin 5600'))
    assert.deepEqual(kelvinOutcome.record.coverage?.skipped, [])
    assert.deepEqual(camKelvin.snapshotHex(), origKelvin)
  })
})
