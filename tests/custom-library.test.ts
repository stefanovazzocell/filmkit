import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  CUSTOM_LIBRARY_KEY,
  addCustomRecipe,
  deleteCustomRecipe,
  loadCustomLibrary,
  renameCustomRecipe,
  saveCustomLibrary,
  updateCustomRecipeValues,
} from '../src/recipes/custom-library.ts'
import { FilmSim } from '../src/profile/enums.ts'
import { PRESET_DEFAULTS } from '../src/profile/preset-translate.ts'

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    clear() { data.clear() },
    getItem(k: string) { return data.get(k) ?? null },
    key(i: number) { return Array.from(data.keys())[i] ?? null },
    removeItem(k: string) { data.delete(k) },
    setItem(k: string, v: string) { data.set(k, v) },
  }
}

describe('Custom Recipe Library CRUD & persistence (recipes/custom-library.ts)', () => {
  it('adds, deduplicates, disambiguates duplicate names, renames, updates, deletes, and persists', () => {
    const storage = createMemoryStorage()
    const baseVals = { ...PRESET_DEFAULTS, filmSimulation: FilmSim.ClassicChrome, color: 2 }

    const r1 = addCustomRecipe([], 'Portra 400', baseVals)
    assert.equal(r1.duplicate, false)
    assert.equal(r1.recipe.name, 'Portra 400')
    assert.equal(r1.items.length, 1)

    // Exact duplicate (same name + same values) is deduplicated
    const dup = addCustomRecipe(r1.items, 'Portra 400', baseVals)
    assert.equal(dup.duplicate, true)
    assert.equal(dup.items.length, 1)
    assert.equal(dup.recipe.id, r1.recipe.id)

    // Same name with different values gets (1) suffix
    const diffVals = { ...baseVals, color: -2 }
    const r2 = addCustomRecipe(r1.items, 'Portra 400', diffVals)
    assert.equal(r2.duplicate, false)
    assert.equal(r2.recipe.name, 'Portra 400 (1)')
    assert.equal(r2.items.length, 2)

    // Rename & update values
    let list = renameCustomRecipe(r2.items, r2.recipe.id, 'Portra Muted')
    list = updateCustomRecipeValues(list, r2.recipe.id, { ...diffVals, clarity: -3 })
    saveCustomLibrary(list, storage)

    const reloaded = loadCustomLibrary(storage)
    assert.equal(reloaded.length, 2)
    const updated = reloaded.find(r => r.id === r2.recipe.id)
    assert.equal(updated?.name, 'Portra Muted')
    assert.equal(updated?.values.clarity, -3)

    // Delete
    const afterDel = deleteCustomRecipe(reloaded, r1.recipe.id)
    assert.equal(afterDel.length, 1)
    assert.equal(afterDel[0]!.id, r2.recipe.id)
  })

  it('returns empty array on corrupt localStorage payload', () => {
    const storage = createMemoryStorage()
    storage.setItem(CUSTOM_LIBRARY_KEY, '{not-valid-json')
    assert.deepEqual(loadCustomLibrary(storage), [])
  })
})
