/**
 * Folder culling state (Pick / Reject flags & 0–5 star ratings) persisted in localStorage.
 *
 * Pure helpers with injectable Storage so unit tests run cleanly in Node.js.
 */

export type CullFlag = 'pick' | 'reject' | null

export interface CullEntry {
  flag: CullFlag
  rating: number // 0..5
}

export type CullFilter = 'all' | 'picked' | 'rated3'

export const CULL_STORAGE_KEY = 'filmkit:cull'

export function cullKey(folderName: string, fileName: string): string {
  return `${folderName}::${fileName}`
}

export function sanitizeCullEntry(raw: unknown): CullEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const flag: CullFlag = r.flag === 'pick' || r.flag === 'reject' ? r.flag : null
  const ratingNum = typeof r.rating === 'number' && Number.isFinite(r.rating)
    ? Math.max(0, Math.min(5, Math.round(r.rating)))
    : 0
  if (flag === null && ratingNum === 0) return null
  return { flag, rating: ratingNum }
}

export function loadCullMap(storage?: Storage): Map<string, CullEntry> {
  const map = new Map<string, CullEntry>()
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return map
  try {
    const raw = store.getItem(CULL_STORAGE_KEY)
    if (!raw) return map
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return map
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = sanitizeCullEntry(v)
      if (entry) map.set(k, entry)
    }
  } catch {
    // Ignore corrupt storage
  }
  return map
}

export function saveCullMap(map: ReadonlyMap<string, CullEntry>, storage?: Storage): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!store) return
  try {
    const obj: Record<string, CullEntry> = {}
    for (const [k, v] of map) {
      if (v.flag !== null || v.rating > 0) {
        obj[k] = { flag: v.flag, rating: v.rating }
      }
    }
    store.setItem(CULL_STORAGE_KEY, JSON.stringify(obj))
  } catch {
    // Ignore quota errors
  }
}

export function matchesCullFilter(entry: CullEntry | undefined, filter: CullFilter): boolean {
  if (filter === 'all') return true
  if (!entry) return false
  if (filter === 'picked') return entry.flag === 'pick'
  if (filter === 'rated3') return entry.rating >= 3
  return true
}
