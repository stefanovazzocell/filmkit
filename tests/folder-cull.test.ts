import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  CULL_STORAGE_KEY,
  cullKey,
  loadCullMap,
  matchesCullFilter,
  sanitizeCullEntry,
  saveCullMap,
  type CullEntry,
} from '../src/folder-cull.ts'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key: string) { return map.get(key) ?? null },
    key(index: number) { return [...map.keys()][index] ?? null },
    removeItem(key: string) { map.delete(key) },
    setItem(key: string, value: string) { map.set(key, value) },
  }
}

describe('folder culling helpers (folder-cull.ts)', () => {
  it('builds stable keys and sanitizes cull entries', () => {
    assert.equal(cullKey('Tokyo', 'DSCF0001.RAF'), 'Tokyo::DSCF0001.RAF')

    assert.equal(sanitizeCullEntry(null), null)
    assert.equal(sanitizeCullEntry({ flag: null, rating: 0 }), null)
    assert.equal(sanitizeCullEntry({ flag: 'invalid', rating: 0 }), null)
    assert.deepEqual(sanitizeCullEntry({ flag: 'pick', rating: 99 }), { flag: 'pick', rating: 5 })
    assert.deepEqual(sanitizeCullEntry({ flag: 'reject', rating: -3 }), { flag: 'reject', rating: 0 })
    assert.deepEqual(sanitizeCullEntry({ flag: 'bogus', rating: 3.6 }), { flag: null, rating: 4 })
  })

  it('persists and reloads cull maps via injectable Storage and handles corrupt JSON', () => {
    const storage = createMemoryStorage()
    const map = new Map<string, CullEntry>([
      ['dir::a.RAF', { flag: 'pick', rating: 4 }],
      ['dir::b.RAF', { flag: 'reject', rating: 0 }],
      ['dir::empty.RAF', { flag: null, rating: 0 }], // should not be persisted
    ])

    saveCullMap(map, storage)
    const loaded = loadCullMap(storage)
    assert.equal(loaded.size, 2)
    assert.deepEqual(loaded.get('dir::a.RAF'), { flag: 'pick', rating: 4 })
    assert.deepEqual(loaded.get('dir::b.RAF'), { flag: 'reject', rating: 0 })
    assert.equal(loaded.has('dir::empty.RAF'), false)

    storage.setItem(CULL_STORAGE_KEY, '{corrupt json')
    assert.equal(loadCullMap(storage).size, 0)
  })

  it('filters entries accurately for all, picked, and rated3', () => {
    const pickedLow: CullEntry = { flag: 'pick', rating: 1 }
    const unflaggedHigh: CullEntry = { flag: null, rating: 3 }
    const rejectedHigh: CullEntry = { flag: 'reject', rating: 5 }

    assert.equal(matchesCullFilter(undefined, 'all'), true)
    assert.equal(matchesCullFilter(undefined, 'picked'), false)
    assert.equal(matchesCullFilter(undefined, 'rated3'), false)

    assert.equal(matchesCullFilter(pickedLow, 'picked'), true)
    assert.equal(matchesCullFilter(pickedLow, 'rated3'), false)

    assert.equal(matchesCullFilter(unflaggedHigh, 'picked'), false)
    assert.equal(matchesCullFilter(unflaggedHigh, 'rated3'), true)

    assert.equal(matchesCullFilter(rejectedHigh, 'picked'), false)
    assert.equal(matchesCullFilter(rejectedHigh, 'rated3'), true)
  })
})
