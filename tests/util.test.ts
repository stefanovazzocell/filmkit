import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { formatExifSummary, parseJpegExif } from '../src/util/exif.ts'
import { parseRafJpegRange } from '../src/util/raf-thumb.ts'
import { PreviewCache } from '../src/util/preview-cache.ts'
import { containerLength, packContainer, unpackContainer } from '../src/ptp/container.ts'
import { ContainerType } from '../src/ptp/constants.ts'

/**
 * Build a minimal synthetic JPEG with an APP1 Exif segment containing IFD0 + ExifIFD.
 * Supports both little-endian ('II') and big-endian ('MM') TIFF byte orders.
 */
function buildSyntheticExifJpeg(opts: {
  littleEndian: boolean
  model: string
  lens: string
  focalLength: [number, number]
  fNumber: [number, number]
  exposureTime: [number, number]
  iso: number
}): Uint8Array {
  const le = opts.littleEndian
  const tiff = new Uint8Array(512)
  const view = new DataView(tiff.buffer)

  // TIFF header (8 bytes)
  view.setUint16(0, le ? 0x4949 : 0x4D4D, false)
  view.setUint16(2, 42, le)
  view.setUint32(4, 8, le) // IFD0 offset = 8

  let heap = 256
  const writeAscii = (str: string): { offset: number; count: number } => {
    const start = heap
    for (let i = 0; i < str.length; i++) tiff[heap++] = str.charCodeAt(i)
    tiff[heap++] = 0
    return { offset: start, count: str.length + 1 }
  }
  const writeRational = (num: number, den: number): number => {
    const start = heap
    view.setUint32(heap, num, le)
    view.setUint32(heap + 4, den, le)
    heap += 8
    return start
  }

  const writeEntry = (pos: number, tag: number, type: number, count: number, valOrOff: number, isShort = false) => {
    view.setUint16(pos, tag, le)
    view.setUint16(pos + 2, type, le)
    view.setUint32(pos + 4, count, le)
    if (isShort) {
      view.setUint16(pos + 8, valOrOff, le)
    } else {
      view.setUint32(pos + 8, valOrOff, le)
    }
  }

  // IFD0 at offset 8: 2 entries (Model, ExifIFD pointer)
  const modelRef = writeAscii(opts.model)
  const exifIfdOffset = 64
  view.setUint16(8, 2, le)
  writeEntry(8 + 2, 0x0110, 2, modelRef.count, modelRef.offset)
  writeEntry(8 + 2 + 12, 0x8769, 4, 1, exifIfdOffset)
  view.setUint32(8 + 2 + 24, 0, le) // next IFD = 0

  // ExifIFD at offset 64: 5 entries (LensModel, FocalLength, FNumber, ExposureTime, ISO)
  const lensRef = writeAscii(opts.lens)
  const flOff = writeRational(opts.focalLength[0], opts.focalLength[1])
  const fnOff = writeRational(opts.fNumber[0], opts.fNumber[1])
  const expOff = writeRational(opts.exposureTime[0], opts.exposureTime[1])

  view.setUint16(exifIfdOffset, 5, le)
  writeEntry(exifIfdOffset + 2 + 0 * 12, 0xA434, 2, lensRef.count, lensRef.offset)
  writeEntry(exifIfdOffset + 2 + 1 * 12, 0x920A, 5, 1, flOff)
  writeEntry(exifIfdOffset + 2 + 2 * 12, 0x829D, 5, 1, fnOff)
  writeEntry(exifIfdOffset + 2 + 3 * 12, 0x829A, 5, 1, expOff)
  writeEntry(exifIfdOffset + 2 + 4 * 12, 0x8827, 3, 1, opts.iso, true)

  const tiffUsed = tiff.subarray(0, heap)
  // JPEG: SOI (2) + APP1 marker (2) + len (2) + "Exif\0\0" (6) + tiffUsed + EOI (2)
  const app1PayloadLen = 6 + tiffUsed.length
  const segLen = 2 + app1PayloadLen
  const jpeg = new Uint8Array(2 + 2 + segLen + 2)
  const jv = new DataView(jpeg.buffer)
  jpeg[0] = 0xFF
  jpeg[1] = 0xD8
  jpeg[2] = 0xFF
  jpeg[3] = 0xE1
  jv.setUint16(4, segLen, false)
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6) // "Exif\0\0"
  jpeg.set(tiffUsed, 12)
  jpeg[jpeg.length - 2] = 0xFF
  jpeg[jpeg.length - 1] = 0xD9
  return jpeg
}

describe('JPEG EXIF parser & formatter (util/exif.ts)', () => {
  it('parses little-endian (II) and big-endian (MM) synthetic JPEG EXIF segments', () => {
    for (const littleEndian of [true, false]) {
      const jpeg = buildSyntheticExifJpeg({
        littleEndian,
        model: 'X-T5',
        lens: 'XF35mmF1.4 R',
        focalLength: [350, 10],
        fNumber: [14, 10],
        exposureTime: [1, 500],
        iso: 160,
      })

      const exif = parseJpegExif(jpeg)
      assert.ok(exif, `failed to parse EXIF (le=${littleEndian})`)
      assert.equal(exif.model, 'X-T5')
      assert.equal(exif.lens, 'XF35mmF1.4 R')
      assert.equal(exif.focalLength, 35)
      assert.equal(exif.fNumber, 1.4)
      assert.equal(exif.exposureTime, 1 / 500)
      assert.equal(exif.iso, 160)
      assert.equal(
        formatExifSummary(exif),
        'X-T5 · XF35mmF1.4 R · 35mm · f/1.4 · 1/500s · ISO 160',
      )
    }
  })

  it('formats long exposures (>= 1s), large f-numbers, and null summaries', () => {
    assert.equal(formatExifSummary(null), '')
    assert.equal(
      formatExifSummary({ model: 'X100VI', fNumber: 11, exposureTime: 2.5, iso: 125 }),
      'X100VI · f/11 · 2.5s · ISO 125',
    )
    assert.equal(
      formatExifSummary({ fNumber: 2.0, exposureTime: 1 }),
      'f/2 · 1s',
    )
    assert.equal(
      formatExifSummary({ model: 'X-T5', iso: 125 }, { maxDR: 800 }),
      'X-T5 · ISO 125 · HDR (DR800+)',
    )
    assert.equal(
      formatExifSummary({ model: 'X-T5', iso: 500 }, { maxDR: 400 }),
      'X-T5 · ISO 500',
    )
    assert.equal(
      formatExifSummary(null, { maxDR: 800 }),
      'HDR (DR800+)',
    )
  })

  it('rejects non-JPEG data, JPEGs without APP1, and truncated headers; tolerates 0xFF padding', () => {
    assert.equal(parseJpegExif(new Uint8Array(4)), null)
    assert.equal(parseJpegExif(new Uint8Array(32)), null)
    // Valid SOI + EOI with no APP1
    assert.equal(parseJpegExif(new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9, 0, 0, 0, 0, 0, 0, 0, 0])), null)

    // Insert extra 0xFF padding bytes before APP1 marker (valid per JPEG spec)
    const clean = buildSyntheticExifJpeg({
      littleEndian: true,
      model: 'X-T5',
      lens: 'XF23mmF2',
      focalLength: [230, 10],
      fNumber: [20, 10],
      exposureTime: [1, 250],
      iso: 200,
    })
    const padded = new Uint8Array(clean.length + 3)
    padded.set(clean.subarray(0, 2), 0)
    padded[2] = 0xFF
    padded[3] = 0xFF
    padded[4] = 0xFF
    padded.set(clean.subarray(2), 5)
    assert.equal(parseJpegExif(padded)?.model, 'X-T5')

    // Corrupt APP1 with bogus TIFF offset must never throw
    const corrupt = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2A, 0x00, 0xFF, 0xFF, 0xFF, 0x7F])
    assert.equal(formatExifSummary(parseJpegExif(corrupt)), '')
  })
})

describe('RAF embedded JPEG header parser (util/raf-thumb.ts)', () => {
  function makeRafHeader(offset: number, length: number, magic = 'FUJIFILMCCD-RAW'): Uint8Array {
    const header = new Uint8Array(128)
    for (let i = 0; i < magic.length; i++) header[i] = magic.charCodeAt(i)
    const view = new DataView(header.buffer)
    view.setUint32(0x54, offset, false)
    view.setUint32(0x58, length, false)
    return header
  }

  it('extracts big-endian JPEG offset (0x54) and length (0x58)', () => {
    const header = makeRafHeader(0x00000094, 0x00347B6C)
    assert.deepEqual(parseRafJpegRange(header), { offset: 0x94, length: 0x347B6C })
  })

  it('rejects invalid magic, short buffers, and out-of-range offsets/lengths', () => {
    assert.equal(parseRafJpegRange(new Uint8Array(0x5B)), null) // too short (< 0x5C)
    assert.equal(parseRafJpegRange(makeRafHeader(0x94, 4096, 'NOT-A-RAF-FILE!')), null)
    assert.equal(parseRafJpegRange(makeRafHeader(0x40, 4096)), null) // offset < 0x5C
    assert.equal(parseRafJpegRange(makeRafHeader(0x94, 512)), null)  // length < 1024
    assert.equal(parseRafJpegRange(makeRafHeader(0x94, 40 * 1024 * 1024)), null) // length > 32MB
  })
})

describe('PreviewCache LRU eviction & URL.revokeObjectURL (util/preview-cache.ts)', () => {
  const originalRevoke = URL.revokeObjectURL

  afterEach(() => {
    URL.revokeObjectURL = originalRevoke
  })

  it('evicts least-recently-used entry, refreshes recency on get(), and revokes evicted URLs', () => {
    const revoked: string[] = []
    URL.revokeObjectURL = (url: string) => { revoked.push(url) }

    const cache = new PreviewCache(2)
    cache.set('k1', { url: 'blob:1', byteLength: 100 })
    cache.set('k2', { url: 'blob:2', byteLength: 200 })

    // Touch k1 so k2 becomes the oldest
    assert.equal(cache.get('k1')?.url, 'blob:1')
    assert.equal(cache.get('missing'), undefined)

    // Inserting k3 evicts k2 and revokes blob:2
    const returned = cache.set('k3', { url: 'blob:3', byteLength: 300 })
    assert.equal(returned, null)
    assert.deepEqual(revoked, ['blob:2'])
    assert.equal(cache.hasUrl('blob:1'), true)
    assert.equal(cache.hasUrl('blob:2'), false)
    assert.equal(cache.hasUrl('blob:3'), true)
    assert.equal(cache.hasUrl(null), false)
  })

  it('does not revoke protectedUrl on eviction and returns it to caller; revokes on replace & clear', () => {
    const revoked: string[] = []
    URL.revokeObjectURL = (url: string) => { revoked.push(url) }

    const cache = new PreviewCache(2)
    cache.set('k1', { url: 'blob:1', byteLength: 100 })
    cache.set('k2', { url: 'blob:2', byteLength: 200 })

    // Evict k1 while blob:1 is protected
    const deferred = cache.set('k3', { url: 'blob:3', byteLength: 300 }, 'blob:1')
    assert.equal(deferred, 'blob:1')
    assert.deepEqual(revoked, [])

    // Overwriting k2 with a new URL revokes the old blob:2 immediately
    cache.set('k2', { url: 'blob:2b', byteLength: 250 })
    assert.deepEqual(revoked, ['blob:2'])

    // Clear revokes all remaining URLs
    cache.clear()
    assert.deepEqual(revoked, ['blob:2', 'blob:3', 'blob:2b'])
    assert.equal(cache.hasUrl('blob:3'), false)
  })

  it('evicts oldest entries to stay under maxBytes cap', () => {
    const revoked: string[] = []
    URL.revokeObjectURL = (url: string) => { revoked.push(url) }

    const cache = new PreviewCache(10, 500)
    cache.set('k1', { url: 'blob:1', byteLength: 200 })
    cache.set('k2', { url: 'blob:2', byteLength: 200 })
    assert.equal(cache.byteSize, 400)

    // Inserting 350 bytes forces eviction of both k1 and k2 so total <= 500
    cache.set('k3', { url: 'blob:3', byteLength: 350 })
    assert.deepEqual(revoked, ['blob:1', 'blob:2'])
    assert.equal(cache.byteSize, 350)
    assert.equal(cache.hasUrl('blob:3'), true)
  })

  it('clear(protectedUrl) preserves protectedUrl while revoking all other entries and resetting byteSize', () => {
    const revoked: string[] = []
    URL.revokeObjectURL = (url: string) => { revoked.push(url) }

    const cache = new PreviewCache(10, 1000)
    cache.set('k1', { url: 'blob:keep', byteLength: 200 })
    cache.set('k2', { url: 'blob:drop', byteLength: 300 })
    assert.equal(cache.byteSize, 500)

    cache.clear('blob:keep')
    assert.deepEqual(revoked, ['blob:drop'])
    assert.equal(cache.byteSize, 0)
    assert.equal(cache.hasUrl('blob:keep'), false)
  })
})

describe('PTP container packing/unpacking (ptp/container.ts)', () => {
  it('round-trips DATA and RESPONSE containers and validates containerLength', () => {
    const dataBytes = new Uint8Array([1, 2, 3, 4, 5])
    const packedData = packContainer({
      type: ContainerType.Data,
      code: 0x900C,
      transactionId: 7,
      params: [],
      data: dataBytes,
    })
    assert.equal(containerLength(packedData), 12 + 5)
    const unpackedData = unpackContainer(packedData)
    assert.equal(unpackedData.type, ContainerType.Data)
    assert.equal(unpackedData.code, 0x900C)
    assert.equal(unpackedData.transactionId, 7)
    assert.deepEqual(unpackedData.data, dataBytes)

    // Slices excess trailing bytes beyond containerLength
    const withTrailing = new Uint8Array(packedData.length + 4)
    withTrailing.set(packedData, 0)
    withTrailing.set([0xDE, 0xAD, 0xBE, 0xEF], packedData.length)
    assert.deepEqual(unpackContainer(withTrailing).data, dataBytes)

    // Rejects containers whose header declares length < 12
    const badLen = new Uint8Array(12)
    new DataView(badLen.buffer).setUint32(0, 8, true)
    assert.throws(() => unpackContainer(badLen), /invalid/i)

    const packedResp = packContainer({
      type: ContainerType.Response,
      code: 0x2001,
      transactionId: 8,
      params: [0x1001, 0x2002],
      data: new Uint8Array(0),
    })
    const unpackedResp = unpackContainer(packedResp)
    assert.equal(unpackedResp.type, ContainerType.Response)
    assert.deepEqual(unpackedResp.params, [0x1001, 0x2002])

    assert.equal(containerLength(new Uint8Array(2)), 0)
    assert.throws(() => unpackContainer(new Uint8Array(8)), /too short/i)
  })
})
