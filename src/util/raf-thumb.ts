/**
 * Zero-dependency Fujifilm RAF embedded JPEG thumbnail extractor.
 *
 * RAF header layout (big-endian):
 *   0x00..0x0E  "FUJIFILMCCD-RAW" magic (15 bytes)
 *   0x54..0x57  uint32 BE: embedded JPEG byte offset
 *   0x58..0x5B  uint32 BE: embedded JPEG byte length
 *
 * Reads only the 128-byte header + embedded JPEG slice so filmstrip
 * thumbnails generate in milliseconds without reading 40–80 MB RAW data.
 */

const RAF_MAGIC = 'FUJIFILMCCD-RAW'

/** Validate whether a buffer begins with the 15-byte Fujifilm RAF magic header. */
export function isValidRafBuffer(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.byteLength < RAF_MAGIC.length) return false
  for (let i = 0; i < RAF_MAGIC.length; i++) {
    if (bytes[i] !== RAF_MAGIC.charCodeAt(i)) return false
  }
  return true
}

/** Parse embedded JPEG byte range from the first >= 92 bytes of a RAF file. */
export function parseRafJpegRange(header: Uint8Array): { offset: number; length: number } | null {
  if (header.byteLength < 0x5C || !isValidRafBuffer(header)) return null
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const offset = view.getUint32(0x54, false)
  const length = view.getUint32(0x58, false)
  if (offset < 0x5C || length < 1024 || length > 32 * 1024 * 1024) return null
  return { offset, length }
}

/** Extract a downscaled JPEG data URL thumbnail from a RAF File or FileSystemFileHandle. */
export async function extractRafThumbnail(
  source: File | FileSystemFileHandle,
  maxDim = 160,
): Promise<string | null> {
  try {
    const file = 'getFile' in source ? await source.getFile() : source
    const headBuf = await file.slice(0, 128).arrayBuffer()
    const range = parseRafJpegRange(new Uint8Array(headBuf))
    if (!range || range.offset + range.length > file.size) return null

    const jpegBlob = file.slice(range.offset, range.offset + range.length, 'image/jpeg')
    const bitmap = await createImageBitmap(jpegBlob)
    try {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(bitmap, 0, 0, w, h)
      return canvas.toDataURL('image/jpeg', 0.75)
    } finally {
      bitmap.close()
    }
  } catch {
    return null
  }
}
