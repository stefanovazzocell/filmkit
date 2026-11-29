/**
 * Camera Backups & Browser Snapshots panel controller (inside Settings modal).
 */

import {
  buildBackupFromStore,
  deleteBackupSnapshot,
  loadBackups,
  parseBackupJson,
  saveBackupSnapshot,
  type FilmKitBackup,
} from '../backup-store.ts'
import {
  addLocalPreset,
  hasLocalDuplicate,
  type PresetStore,
  type WorkingPreset,
} from '../preset-store.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import { downloadJsonFile, el, type DialogButton } from './dom.ts'

export interface BackupPanelDeps {
  backupListEl: HTMLElement
  btnSnapshotBackup: HTMLButtonElement
  btnExportBackup: HTMLButtonElement
  btnImportBackup: HTMLButtonElement
  getStore: () => PresetStore
  getWorkingCopies: () => Map<string, WorkingPreset>
  getActiveId: () => string | null
  getCameraModel: () => string | undefined
  closeSettingsModal: () => void
  applyToUI: (name: string, values: PresetUIValues) => void
  flushSaveLocal: () => void
  renderPresetList: () => void
  updatePresetBar: () => void
  showDialog: (title: string, message: string | Node, buttons: DialogButton[]) => Promise<number>
  log: (msg: string) => void
}

export function initBackupPanel(deps: BackupPanelDeps): {
  renderBackupList: () => void
  restoreBackup: (backup: FilmKitBackup) => Promise<void>
} {
  async function restoreBackup(backup: FilmKitBackup) {
    const store = deps.getStore()
    const workingCopies = deps.getWorkingCopies()
    let addedLocals = 0
    for (const lp of backup.localPresets) {
      if (!hasLocalDuplicate(store, lp.name, lp.values, workingCopies)) {
        addLocalPreset(store, lp.name, lp.values)
        addedLocals++
      }
    }
    if (addedLocals > 0) deps.flushSaveLocal()

    let stagedSlots = 0
    const hasSlots = backup.slots.some(Boolean)
    if (hasSlots && store.slotCount > 0) {
      const choice = await deps.showDialog(
        'Restore Camera Slots',
        `Stage ${backup.slots.filter(Boolean).length} slot(s) from "${backup.name}" into C1\u2013C${store.slotCount}? `
        + 'Changes will be staged as unsaved until you click "Save Presets in Camera".',
        [{ label: 'Local Only' }, { label: 'Stage Slots', primary: true }],
      )
      if (choice === 1) {
        for (let i = 0; i < Math.min(backup.slots.length, store.slotCount); i++) {
          const entry = backup.slots[i]
          const slotId = store.slotMap[i]
          if (!entry || !slotId) continue
          workingCopies.set(slotId, { name: entry.name, values: { ...entry.values } })
          stagedSlots++
        }
        const activeId = deps.getActiveId()
        if (activeId && workingCopies.has(activeId)) {
          const wc = workingCopies.get(activeId)!
          deps.applyToUI(wc.name, wc.values)
        }
      }
    }

    deps.renderPresetList()
    deps.updatePresetBar()
    deps.log(`Restored backup "${backup.name}": ${addedLocals} local(s) added, ${stagedSlots} slot(s) staged`)
    await deps.showDialog(
      'Backup Restored',
      `Added ${addedLocals} local preset(s)` + (stagedSlots ? ` and staged ${stagedSlots} camera slot(s) for review.` : '.'),
      [{ label: 'OK', primary: true }],
    )
  }

  function renderBackupList() {
    deps.backupListEl.replaceChildren()
    const backups = loadBackups()
    if (backups.length === 0) {
      deps.backupListEl.appendChild(el('div', 'No snapshots saved in this browser yet.', 'backup-empty'))
      return
    }
    for (const bk of backups) {
      const row = el('div', undefined, 'backup-row')
      const meta = el('div', undefined, 'backup-meta')
      meta.appendChild(el('div', bk.name, 'backup-name'))
      const slotCount = bk.slots.filter(Boolean).length
      const dateLabel = bk.createdAt.slice(0, 16).replace('T', ' ')
      meta.appendChild(el('div', `${dateLabel} · ${slotCount} slots · ${bk.localPresets.length} local`, 'backup-sub'))
      row.appendChild(meta)

      const restoreBtn = el('button', 'Restore', 'log-btn')
      restoreBtn.addEventListener('click', () => { deps.closeSettingsModal(); restoreBackup(bk) })
      row.appendChild(restoreBtn)

      const delBtn = el('button', '\u00d7', 'log-btn')
      delBtn.title = 'Delete snapshot'
      delBtn.addEventListener('click', () => {
        deleteBackupSnapshot(bk.id)
        renderBackupList()
      })
      row.appendChild(delBtn)
      deps.backupListEl.appendChild(row)
    }
  }

  deps.btnSnapshotBackup.addEventListener('click', () => {
    const bk = buildBackupFromStore(deps.getStore(), deps.getWorkingCopies(), deps.getCameraModel())
    saveBackupSnapshot(bk)
    renderBackupList()
    deps.log(`Saved browser snapshot: "${bk.name}"`)
  })

  deps.btnExportBackup.addEventListener('click', () => {
    const bk = buildBackupFromStore(deps.getStore(), deps.getWorkingCopies(), deps.getCameraModel())
    const safe = (bk.cameraModel || 'filmkit').replace(/[^a-zA-Z0-9_\-]/g, '_')
    downloadJsonFile(`${safe}_backup_${bk.createdAt.slice(0, 10)}.filmkit-backup.json`, bk)
    deps.log(`Exported full backup: "${bk.name}"`)
  })

  deps.btnImportBackup.addEventListener('click', () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,.filmkit-backup.json'
    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const parsed = parseBackupJson(JSON.parse(await file.text()))
        if (!parsed) {
          await deps.showDialog('Invalid Backup', 'File is not a valid FilmKit backup (.filmkit-backup.json).', [{ label: 'OK', primary: true }])
          return
        }
        deps.closeSettingsModal()
        await restoreBackup(parsed)
      } catch {
        await deps.showDialog('Invalid Backup', 'Failed to parse backup JSON file.', [{ label: 'OK', primary: true }])
      }
    })
    input.click()
  })

  return { renderBackupList, restoreBackup }
}
