/**
 * Minimal zero-dependency JPEG EXIF reader for the FilmKit metadata strip.
 * Extracts Model, LensModel, FocalLength, FNumber, ExposureTime, and ISO.
 */

export interface ExifSummary {
  model?: string
  lens?: string
  focalLength?: number
  fNumber?: number
  exposureTime?: number
  iso?: number
}

function readAscii(view: DataView, offset: number, count: number): string {
  let out = ''
  const end = Math.min(view.byteLength, offset + count)
  for (let i = offset; i < end; i++) {
    const c = view.getUint8(i)
    if (c === 0) break
    out += String.fromCharCode(c)
  }
  return out.trim()
}

function readRational(view: DataView, offset: number, le: boolean): number | undefined {
  if (offset + 8 > view.byteLength) return undefined
  const num = view.getUint32(offset, le)
  const den = view.getUint32(offset + 4, le)
  return den > 0 ? num / den : undefined
}

function parseIFD(
  view: DataView,
  tiffStart: number,
  ifdOffset: number,
  le: boolean,
  out: ExifSummary,
): number | null {
  const start = tiffStart + ifdOffset
  if (start + 2 > view.byteLength) return null
  const count = view.getUint16(start, le)
  let exifIfdPtr: number | null = null

  for (let i = 0; i < count; i++) {
    const entry = start + 2 + i * 12
    if (entry + 12 > view.byteLength) break
    const tag = view.getUint16(entry, le)
    const type = view.getUint16(entry + 2, le)
    const num = view.getUint32(entry + 4, le)
    const valOff = entry + 8

    const dataOffset = () => tiffStart + view.getUint32(valOff, le)

    if (tag === 0x8769 && type === 4) {
      exifIfdPtr = view.getUint32(valOff, le)
    } else if (tag === 0x0110 && type === 2) {
      out.model = readAscii(view, num <= 4 ? valOff : dataOffset(), num)
    } else if (tag === 0xA434 && type === 2) {
      out.lens = readAscii(view, num <= 4 ? valOff : dataOffset(), num)
    } else if (tag === 0x920A && type === 5) {
      out.focalLength = readRational(view, dataOffset(), le)
    } else if (tag === 0x829D && type === 5) {
      out.fNumber = readRational(view, dataOffset(), le)
    } else if (tag === 0x829A && type === 5) {
      out.exposureTime = readRational(view, dataOffset(), le)
    } else if (tag === 0x8827 && type === 3) {
      out.iso = view.getUint16(valOff, le)
    }
  }
  return exifIfdPtr
}

export function parseJpegExif(bytes: Uint8Array): ExifSummary | null {
  try {
    if (bytes.length < 12 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

    let offset = 2
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xFF) break
      // Skip any 0xFF fill/padding bytes per JPEG spec (ISO/IEC 10918-1)
      while (offset < bytes.length && bytes[offset] === 0xFF) offset++
      if (offset >= bytes.length) break
      const marker = bytes[offset]
      offset++
      if (marker === 0xDA || marker === 0xD9) break // SOS / EOI
      if (offset + 2 > bytes.length) break
      const segLen = view.getUint16(offset, false)
      if (segLen < 2 || offset + segLen > bytes.length) break

      if (marker === 0xE1 && segLen >= 16) {
        // Check "Exif\0\0"
        const header = readAscii(view, offset + 2, 6)
        if (header === 'Exif') {
          const tiffStart = offset + 8
          if (tiffStart + 8 > bytes.length) return null
          const endian = view.getUint16(tiffStart, false)
          const le = endian === 0x4949
          if (!le && endian !== 0x4D4D) return null
          const ifd0 = view.getUint32(tiffStart + 4, le)
          const out: ExifSummary = {}
          const exifPtr = parseIFD(view, tiffStart, ifd0, le, out)
          if (exifPtr !== null) {
            parseIFD(view, tiffStart, exifPtr, le, out)
          }
          return out
        }
      }
      offset += segLen
    }
    return null
  } catch {
    return null
  }
}

export function formatExifSummary(
  exif: ExifSummary | null,
  opts?: { maxDR?: number | null },
): string {
  const parts: string[] = []
  if (exif) {
    if (exif.model) parts.push(exif.model)
    if (exif.lens) parts.push(exif.lens)
    if (exif.focalLength !== undefined) parts.push(`${Math.round(exif.focalLength)}mm`)
    if (exif.fNumber !== undefined) {
      const f = exif.fNumber >= 10 ? exif.fNumber.toFixed(0) : exif.fNumber.toFixed(1).replace(/\.0$/, '')
      parts.push(`f/${f}`)
    }
    if (exif.exposureTime !== undefined && exif.exposureTime > 0) {
      parts.push(
        exif.exposureTime >= 1
          ? `${exif.exposureTime.toFixed(1).replace(/\.0$/, '')}s`
          : `1/${Math.round(1 / exif.exposureTime)}s`,
      )
    }
    if (exif.iso !== undefined && exif.iso > 0) parts.push(`ISO ${exif.iso}`)
  }
  if (opts?.maxDR !== undefined && opts.maxDR !== null && opts.maxDR >= 800) {
    parts.push('HDR (DR800+)')
  }
  return parts.join(' · ')
}
