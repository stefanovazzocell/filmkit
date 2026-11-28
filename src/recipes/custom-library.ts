/**
 * User's persistent Custom Recipe Library stored in localStorage.
 *
 * Pure CRUD helpers with injectable Storage for zero-dependency Node.js tests.
 */

import {
  sanitizePresetName,
  sanitizePresetValues,
  type PresetUIValues,
} from '../profile/preset-translate.ts'
import { valuesChanged } from '../preset-store.ts'

export const CUSTOM_LIBRARY_KEY = 'filmkit:custom-library'

export interface CustomRecipe {
  id: string
  name: string
  values: PresetUIValues
  updatedAt: number
}

function genCustomId(): string {
  return `lib_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function loadCustomLibrary(storage?: Storage): CustomRecipe[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return []
  try {
    const raw = store.getItem(CUSTOM_LIBRARY_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: CustomRecipe[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      if (typeof r.id !== 'string' || typeof r.name !== 'string' || !r.values || typeof r.values !== 'object') continue
      out.push({
        id: r.id,
        name: sanitizePresetName(r.name),
        values: sanitizePresetValues(r.values as Partial<PresetUIValues>),
        updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
      })
    }
    return out
  } catch {
    return []
  }
}

export function saveCustomLibrary(items: readonly CustomRecipe[], storage?: Storage): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return
  try {
    store.setItem(CUSTOM_LIBRARY_KEY, JSON.stringify(items))
  } catch {
    // Ignore quota errors
  }
}

/**
 * Add a recipe to the Custom Library.
 * - Exact duplicate (same name + identical values) → returns existing recipe with `duplicate: true`.
 * - Same name with different values → disambiguates with ` (1)`, ` (2)`, etc.
 */
export function addCustomRecipe(
  items: readonly CustomRecipe[],
  rawName: string,
  rawValues: Readonly<PresetUIValues>,
): { items: CustomRecipe[]; recipe: CustomRecipe; duplicate: boolean } {
  const cleanName = sanitizePresetName(rawName)
  const cleanValues = sanitizePresetValues(rawValues)

  const existingDup = items.find(
    r => r.name === cleanName && !valuesChanged(r.values, cleanValues),
  )
  if (existingDup) {
    return { items: [...items], recipe: existingDup, duplicate: true }
  }

  const names = new Set(items.map(r => r.name))
  let finalName = cleanName
  if (names.has(finalName)) {
    let n = 1
    while (names.has(`${cleanName} (${n})`)) n++
    finalName = sanitizePresetName(`${cleanName} (${n})`)
  }

  const recipe: CustomRecipe = {
    id: genCustomId(),
    name: finalName,
    values: cleanValues,
    updatedAt: Date.now(),
  }
  return { items: [recipe, ...items], recipe, duplicate: false }
}

export function renameCustomRecipe(
  items: readonly CustomRecipe[],
  id: string,
  newName: string,
): CustomRecipe[] {
  const clean = sanitizePresetName(newName)
  return items.map(r => (r.id === id ? { ...r, name: clean, updatedAt: Date.now() } : r))
}

export function updateCustomRecipeValues(
  items: readonly CustomRecipe[],
  id: string,
  values: Readonly<PresetUIValues>,
): CustomRecipe[] {
  const clean = sanitizePresetValues(values)
  return items.map(r => (r.id === id ? { ...r, values: clean, updatedAt: Date.now() } : r))
}

export function deleteCustomRecipe(
  items: readonly CustomRecipe[],
  id: string,
): CustomRecipe[] {
  return items.filter(r => r.id !== id)
}
