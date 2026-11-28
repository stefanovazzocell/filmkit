import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { expectedExtension, runBatchConvert, type BatchEntry } from '../src/batch.ts'
import { CONTAINER_INFO, FileType } from '../src/profile/enums.ts'
import { D185_STANDARD_SIZE, patchProfile } from '../src/profile/d185.ts'
import type { CameraBackend, ConvertRequest } from '../src/ptp/backend.ts'

function makeMockRafFileHandle(name: string, bytes: Uint8Array): FileSystemFileHandle {
  return {
    kind: 'file',
    name,
    async getFile() {
      return {
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        },
      } as File
    },
  } as unknown as FileSystemFileHandle
}

function makeSyntheticRafBytes(): Uint8Array {
  const buf = new Uint8Array(64)
  const magic = 'FUJIFILMCCD-RAW'
  for (let i = 0; i < magic.length; i++) buf[i] = magic.charCodeAt(i)
  return buf
}

function makeMockTargetDir(initialFiles: Record<string, Uint8Array> = {}) {
  const files = new Map<string, Uint8Array>(Object.entries(initialFiles))
  const handle = {
    kind: 'directory',
    name: 'out',
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!options?.create && !files.has(name)) {
        throw new Error(`NotFoundError: ${name}`)
      }
      return {
        kind: 'file',
        name,
        async createWritable() {
          let chunks: Uint8Array[] = []
          return {
            async write(data: Uint8Array) { chunks.push(new Uint8Array(data)) },
            async close() {
              const total = chunks.reduce((s, c) => s + c.length, 0)
              const out = new Uint8Array(total)
              let off = 0
              for (const c of chunks) { out.set(c, off); off += c.length }
              files.set(name, out)
            },
            async abort() { chunks = [] },
          }
        },
      }
    },
  } as unknown as FileSystemDirectoryHandle
  return { handle, files }
}

describe('batch expectedExtension (batch.ts)', () => {
  it('matches CONTAINER_INFO extensions for JPEG, TIFF8, TIFF16, HEIF, and default', () => {
    assert.equal(expectedExtension(undefined), CONTAINER_INFO.jpeg.ext)
    assert.equal(expectedExtension(FileType.JPEG), CONTAINER_INFO.jpeg.ext)
    assert.equal(expectedExtension(FileType.TIFF8), CONTAINER_INFO.tiff.ext)
    assert.equal(expectedExtension(FileType.TIFF16), CONTAINER_INFO.tiff.ext)
    assert.equal(expectedExtension(FileType.HEIF), CONTAINER_INFO.heif.ext)
  })
})

describe('runBatchConvert (batch.ts)', () => {
  it('converts valid RAFs, skips existing files when conflict=skip, and rejects invalid RAFs', async () => {
    const fakeJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
    const mockCamera = {
      async convert(req: ConvertRequest) {
        if (req.params) patchProfile(new Uint8Array(D185_STANDARD_SIZE), req.params)
        return { image: fakeJpeg }
      },
    } as unknown as CameraBackend

    const { handle: targetDir, files } = makeMockTargetDir({
      'DSCF0001.jpg': new Uint8Array([1, 2, 3]),
    })

    const entries: BatchEntry[] = [
      { name: 'DSCF0001.RAF', handle: makeMockRafFileHandle('DSCF0001.RAF', makeSyntheticRafBytes()) },
      { name: 'DSCF0002.RAF', handle: makeMockRafFileHandle('DSCF0002.RAF', makeSyntheticRafBytes()) },
      { name: 'TINY.RAF', handle: makeMockRafFileHandle('TINY.RAF', new Uint8Array(4)) },
      { name: 'BAD.RAF', handle: makeMockRafFileHandle('BAD.RAF', new Uint8Array(32)) },
    ]

    const saved: string[] = []
    const res = await runBatchConvert({
      camera: mockCamera,
      entries,
      targetDir,
      renderParams: { fileType: FileType.JPEG },
      conflict: 'skip',
      signal: new AbortController().signal,
      onProgress: () => {},
      onFileSaved: (n) => saved.push(n),
      log: () => {},
    })

    assert.equal(res.skipped, 1)
    assert.equal(res.succeeded, 1)
    assert.equal(res.uploadedAny, true)
    assert.equal(res.cancelled, false)
    assert.equal(res.failed.length, 2)
    assert.deepEqual(saved, ['DSCF0002.RAF'])
    assert.deepEqual(files.get('DSCF0002.jpg'), fakeJpeg)
  })

  it('stops cleanly when AbortSignal is aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    const { handle: targetDir } = makeMockTargetDir()
    const res = await runBatchConvert({
      camera: {} as CameraBackend,
      entries: [{ name: 'DSCF0001.RAF', handle: makeMockRafFileHandle('DSCF0001.RAF', makeSyntheticRafBytes()) }],
      targetDir,
      renderParams: {},
      conflict: 'overwrite',
      signal: ac.signal,
      onProgress: () => {},
      log: () => {},
    })
    assert.equal(res.cancelled, true)
    assert.equal(res.succeeded, 0)
    assert.equal(res.uploadedAny, false)
  })

  it('uses resolveParams per file when provided (per-photo folder edit batch mode)', async () => {
    const fakeJpeg = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10])
    const seenFilmSims: Array<number | undefined> = []
    const mockCamera = {
      async convert(req: ConvertRequest) {
        seenFilmSims.push(req.params?.filmSimulation)
        return { image: fakeJpeg }
      },
    } as unknown as CameraBackend

    const { handle: targetDir } = makeMockTargetDir()
    const entries: BatchEntry[] = [
      { name: 'DSCF0001.RAF', handle: makeMockRafFileHandle('DSCF0001.RAF', makeSyntheticRafBytes()) },
      { name: 'DSCF0002.RAF', handle: makeMockRafFileHandle('DSCF0002.RAF', makeSyntheticRafBytes()) },
    ]

    const res = await runBatchConvert({
      camera: mockCamera,
      entries,
      targetDir,
      renderParams: { filmSimulation: 1 },
      resolveParams: (entry) => entry.name === 'DSCF0002.RAF' ? { filmSimulation: 17 } : { filmSimulation: 11 },
      conflict: 'overwrite',
      signal: new AbortController().signal,
      onProgress: () => {},
      log: () => {},
    })

    assert.equal(res.succeeded, 2)
    assert.deepEqual(seenFilmSims, [11, 17])
  })
})
