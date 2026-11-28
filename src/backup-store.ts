/**
 * Browser-stored camera snapshots and full backup/restore (.filmkit-backup.json).
 */

import {
  sanitizePresetName,
  sanitizePresetValues,
  type PresetUIValues,
} from './profile/preset-translate.ts'
import type { PresetStore, WorkingPreset } from './preset-store.ts'

export interface BackupSlotEntry {
  slot: number
  name: string
  values: PresetUIValues
}

export interface FilmKitBackup {
  filmkitBackup: 1
  id: string
  name: string
  createdAt: string
  cameraModel?: string
  slots: Array<BackupSlotEntry | null>
  localPresets: Array<{ name: string; values: PresetUIValues }>
}

const BACKUPS_KEY = 'filmkit:backups'
const MAX_BACKUPS = 20

export function buildBackupFromStore(
  store: PresetStore,
  workingCopies: ReadonlyMap<string, WorkingPreset>,
  cameraModel?: string,
  customName?: string,
): FilmKitBackup {
  const now = new Date()
  const dateStr = now.toISOString().slice(0, 10)
  const slots: Array<BackupSlotEntry | null> = store.slotMap.map((id, i) => {
    if (!id) return null
    const wc = workingCopies.get(id)
    const p = store.presets.get(id)
    if (!p && !wc) return null
    return {
      slot: i + 1,
      name: sanitizePresetName(wc?.name ?? p!.name),
      values: { ...(wc?.values ?? p!.values) },
    }
  })

  const localPresets = [...store.presets.values()]
    .filter(p => p.origin === 'local')
    .map(p => {
      const wc = workingCopies.get(p.id)
      return {
        name: sanitizePresetName(wc?.name ?? p.name),
        values: { ...(wc?.values ?? p.values) },
      }
    })

  return {
    filmkitBackup: 1,
    id: `bk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: sanitizePresetName(customName ?? `${cameraModel || 'Local'} — ${dateStr}`),
    createdAt: now.toISOString(),
    cameraModel: cameraModel || undefined,
    slots,
    localPresets,
  }
}

export function parseBackupJson(raw: unknown): FilmKitBackup | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.filmkitBackup !== 1) return null

  const rawSlots = Array.isArray(obj.slots) ? obj.slots : []
  const slots: Array<BackupSlotEntry | null> = rawSlots.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') return null
    const e = entry as Record<string, unknown>
    if (!e.values || typeof e.values !== 'object') return null
    const slotNum = typeof e.slot === 'number' && Number.isFinite(e.slot) ? Math.trunc(e.slot) : idx + 1
    return {
      slot: slotNum,
      name: sanitizePresetName(e.name, `C${slotNum}`),
      values: sanitizePresetValues(e.values as Record<string, unknown>),
    }
  })

  const rawLocals = Array.isArray(obj.localPresets) ? obj.localPresets : []
  const localPresets = rawLocals
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object' && 'values' in p && p.values && typeof p.values === 'object'))
    .map(p => ({
      name: sanitizePresetName(p.name),
      values: sanitizePresetValues(p.values as Record<string, unknown>),
    }))

  return {
    filmkitBackup: 1,
    id: typeof obj.id === 'string' && obj.id ? obj.id : `bk_${Date.now()}`,
    name: sanitizePresetName(obj.name, 'Imported Backup'),
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    cameraModel: typeof obj.cameraModel === 'string' ? obj.cameraModel.slice(0, 64) : undefined,
    slots,
    localPresets,
  }
}

export function loadBackups(): FilmKitBackup[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const raw = localStorage.getItem(BACKUPS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.map(parseBackupJson).filter((b): b is FilmKitBackup => b !== null)
  } catch {
    return []
  }
}

function persistBackups(list: FilmKitBackup[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(BACKUPS_KEY, JSON.stringify(list.slice(0, MAX_BACKUPS)))
  } catch {
    // Ignore quota errors
  }
}

export function saveBackupSnapshot(backup: FilmKitBackup): FilmKitBackup[] {
  const list = [backup, ...loadBackups().filter(b => b.id !== backup.id)].slice(0, MAX_BACKUPS)
  persistBackups(list)
  return list
}

export function deleteBackupSnapshot(id: string): FilmKitBackup[] {
  const list = loadBackups().filter(b => b.id !== id)
  persistBackups(list)
  return list
}
