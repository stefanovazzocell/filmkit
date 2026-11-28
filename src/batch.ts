/**
 * Sequential batch RAW conversion for a folder of Fujifilm RAF files.
 *
 * Uses camera.loadRaf(..., buildProfile) with fullResolution: true so each RAF
 * requires only a single upload + single ISP conversion, keeping memory flat.
 */

import { CancelledError } from './ptp/session.ts'
import type { CameraBackend } from './ptp/backend.ts'
import type { ConversionParams } from './profile/d185.ts'
import { CONTAINER_INFO, FileType, detectImageContainer, fileTypeToContainer } from './profile/enums.ts'
import { isValidRafBuffer } from './util/raf-thumb.ts'

export interface BatchEntry {
  name: string
  handle: FileSystemFileHandle
}

export interface BatchProgress {
  index: number
  total: number
  currentName: string
  etaSec: number | null
}

export interface BatchResult {
  succeeded: number
  skipped: number
  failed: Array<{ name: string; error: string }>
  cancelled: boolean
  uploadedAny: boolean
}

export interface BatchConvertOptions {
  camera: CameraBackend
  entries: BatchEntry[]
  targetDir: FileSystemDirectoryHandle
  renderParams: ConversionParams
  /** Optional per-file parameter resolver (e.g. per-photo folder edits). */
  resolveParams?: (entry: BatchEntry) => ConversionParams
  conflict: 'skip' | 'overwrite'
  signal: AbortSignal
  onProgress: (p: BatchProgress) => void
  onFileSaved?: (name: string) => void
  log: (msg: string) => void
}

export function expectedExtension(fileType?: number): string {
  return CONTAINER_INFO[fileTypeToContainer(fileType)].ext
}

export async function runBatchConvert(opts: BatchConvertOptions): Promise<BatchResult> {
  const { camera, entries, targetDir, renderParams, resolveParams, conflict, signal, onProgress, onFileSaved, log } = opts
  const result: BatchResult = { succeeded: 0, skipped: 0, failed: [], cancelled: false, uploadedAny: false }
  const total = entries.length
  const startTime = Date.now()
  let processed = 0

  for (let i = 0; i < total; i++) {
    if (signal.aborted) {
      result.cancelled = true
      break
    }

    const entry = entries[i]
    const entryParams = resolveParams ? resolveParams(entry) : renderParams
    const isTiff16 = entryParams.fileType === FileType.TIFF16
    const expectedExt = expectedExtension(entryParams.fileType)
    const elapsedSec = (Date.now() - startTime) / 1000
    const etaSec = processed > 0 ? Math.round((elapsedSec / processed) * (total - i)) : null
    onProgress({ index: i, total, currentName: entry.name, etaSec })

    const baseName = entry.name.replace(/\.RAF$/i, '')

    if (conflict === 'skip') {
      try {
        await targetDir.getFileHandle(`${baseName}${expectedExt}`, { create: false })
        result.skipped++
        log(`Batch skip (exists): ${entry.name}`)
        continue
      } catch {
        // Does not exist — proceed
      }
    }

    try {
      const file = await entry.handle.getFile()
      const data = await file.arrayBuffer()
      if (!isValidRafBuffer(data)) {
        result.failed.push({ name: entry.name, error: 'Invalid RAF header' })
        continue
      }

      if (signal.aborted) {
        result.cancelled = true
        break
      }

      result.uploadedAny = true
      const { image: bytes } = await camera.convert({
        raf: data,
        rafId: `${entry.name}:${data.byteLength}`,
        params: entryParams,
        options: {
          fullResolution: true,
          thumbnail: false,
          timeoutMs: isTiff16 ? 90_000 : 60_000,
          cancellable: false,
        },
      })

      if (signal.aborted) {
        result.cancelled = true
        break
      }

      const container = detectImageContainer(bytes) ?? 'jpeg'
      const info = CONTAINER_INFO[container]
      const outName = `${baseName}${info.ext}`

      // Re-check conflict if camera fell back to a different container extension
      if (conflict === 'skip' && info.ext !== expectedExt) {
        try {
          await targetDir.getFileHandle(outName, { create: false })
          result.skipped++
          log(`Batch skip (exists): ${outName}`)
          continue
        } catch {
          // Does not exist — proceed
        }
      }

      const outHandle = await targetDir.getFileHandle(outName, { create: true })
      const writable = await outHandle.createWritable()
      try {
        await writable.write(bytes as Uint8Array<ArrayBuffer>)
        await writable.close()
      } catch (writeErr) {
        await writable.abort().catch(() => {})
        throw writeErr
      }

      result.succeeded++
      processed++
      onFileSaved?.(entry.name)
      log(`Batch saved: ${outName}`)
    } catch (err) {
      if (err instanceof CancelledError && signal.aborted) {
        result.cancelled = true
        break
      }
      result.failed.push({ name: entry.name, error: String(err) })
      log(`Batch error (${entry.name}): ${err}`)
    }
  }

  onProgress({ index: total, total, currentName: '', etaSec: 0 })
  return result
}
