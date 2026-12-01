/**
 * Fujifilm native camera settings backup (`FUJIFILMX-BACKUP` binary .dat)
 * header validation and PTP ObjectInfo builder.
 *
 * Protocol notes (verified across X100VI & X-T5 in USB RAW CONV./BACKUP RESTORE mode):
 *   - Download: GetObjectInfo(0) -> GetObject(0) (ObjectFormat 0x5000).
 *   - Restore:  SendObjectInfo([0, 0], 1076-byte ObjectInfo) -> SendObject([], data).
 *   - Header:   0x00..0x10 ASCII "FUJIFILMX-BACKUP", 0x10..0x14 version ("0100"),
 *               0x14..0x34 NUL-padded ASCII model name, 0x98 u32 payloadStart (0xA8),
 *               0xA0 u32 payloadLength.
 */

export const NATIVE_BACKUP_MAGIC = 'FUJIFILMX-BACKUP'
export const NATIVE_BACKUP_OBJECT_INFO_SIZE = 1076
export const NATIVE_BACKUP_OBJECT_FORMAT = 0x5000
const NATIVE_BACKUP_MAX_BYTES = 256 * 1024

export type NativeBackupHeaderResult =
  | { ok: true; model: string; version: string; size: number }
  | { ok: false; error: string }

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let end = start
  const max = Math.min(bytes.length, start + len)
  while (end < max && bytes[end] !== 0) end++
  return new TextDecoder('ascii').decode(bytes.subarray(start, end)).trim()
}

/** Validate a downloaded or user-selected FUJIFILMX-BACKUP binary file. */
export function parseNativeBackupHeader(bytes: Uint8Array): NativeBackupHeaderResult {
  if (bytes.length < 0xA8) {
    return { ok: false, error: `File too short (${bytes.length} bytes) to be a FUJIFILMX-BACKUP.` }
  }
  if (bytes.length > NATIVE_BACKUP_MAX_BYTES) {
    return { ok: false, error: `File too large (${bytes.length} bytes) to be a camera settings backup.` }
  }
  const magic = readAscii(bytes, 0, 16)
  if (magic !== NATIVE_BACKUP_MAGIC) {
    return { ok: false, error: 'Not a valid FUJIFILMX-BACKUP file (missing magic header).' }
  }
  const version = readAscii(bytes, 0x10, 4)
  const model = readAscii(bytes, 0x14, 32)
  if (!model) {
    return { ok: false, error: 'Backup header is missing camera model name.' }
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const payloadStart = view.getUint32(0x98, true)
  const payloadLength = view.getUint32(0xA0, true)
  if (payloadStart !== 0xA8 || payloadStart + payloadLength !== bytes.length) {
    return {
      ok: false,
      error: `Backup payload size mismatch (header expects ${payloadStart + payloadLength} bytes, file is ${bytes.length} bytes).`,
    }
  }

  return { ok: true, model, version, size: bytes.length }
}

/**
 * Build the exact 1076-byte PTP ObjectInfo expected by Fujifilm cameras
 * for SendObjectInfo([0, 0]) before restoring a native backup.
 */
export function buildNativeBackupObjectInfo(fileLength: number): Uint8Array<ArrayBuffer> {
  const oi = new Uint8Array(NATIVE_BACKUP_OBJECT_INFO_SIZE) as Uint8Array<ArrayBuffer>
  const view = new DataView(oi.buffer)
  view.setUint32(0, 0, true)                           // StorageID
  view.setUint16(4, NATIVE_BACKUP_OBJECT_FORMAT, true) // ObjectFormat = 0x5000
  view.setUint16(6, 0, true)                           // ProtectionStatus
  view.setUint32(8, fileLength >>> 0, true)            // ObjectCompressedSize
  return oi
}
