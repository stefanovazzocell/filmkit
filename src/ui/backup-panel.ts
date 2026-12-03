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
import type { CameraBackend } from '../ptp/backend.ts'
import { parseNativeBackupHeader } from '../ptp/native-backup.ts'
import { downloadBlob, downloadJsonFile, el, type DialogButton } from './dom.ts'

export interface BackupPanelDeps {
  backupListEl: HTMLElement
  btnSnapshotBackup: HTMLButtonElement
  btnExportBackup: HTMLButtonElement
  btnImportBackup: HTMLButtonElement
  btnNativeBackup: HTMLButtonElement
  btnNativeRestore: HTMLButtonElement
  getCamera: () => CameraBackend | null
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
  showToast: (msg: string) => void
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
        + 'Changes will be staged as unsaved until you click "Save to Camera".',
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
      `Added ${addedLocals} local recipe(s)` + (stagedSlots ? ` and staged ${stagedSlots} camera slot(s) for review.` : '.'),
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
      delBtn.setAttribute('aria-label', 'Delete snapshot')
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
    deps.showToast('Snapshot saved')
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

  deps.btnNativeBackup.addEventListener('click', async () => {
    const cam = deps.getCamera()
    if (!cam?.connected) return
    const prev = deps.btnNativeBackup.textContent
    deps.btnNativeBackup.disabled = true
    deps.btnNativeBackup.textContent = 'Downloading\u2026'
    try {
      const bytes = await cam.downloadNativeBackup()
      const safeModel = (cam.modelName || 'fujifilm').replace(/[^a-zA-Z0-9_\-]/g, '_')
      const dateStr = new Date().toISOString().slice(0, 10)
      downloadBlob(
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }),
        `${safeModel}_backup_${dateStr}.dat`,
      )
      deps.showToast('Camera backup (.dat) downloaded')
    } catch (err) {
      deps.log(`Native backup error: ${err}`)
      await deps.showDialog('Camera Backup Failed', String(err), [{ label: 'OK', primary: true }])
    } finally {
      deps.btnNativeBackup.textContent = prev
      deps.btnNativeBackup.disabled = !deps.getCamera()?.connected
    }
  })

  deps.btnNativeRestore.addEventListener('click', () => {
    const cam = deps.getCamera()
    if (!cam?.connected) return
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.dat'
    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) return
      const activeCam = deps.getCamera()
      if (!activeCam?.connected) return
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = parseNativeBackupHeader(bytes)
        if (!parsed.ok) {
          await deps.showDialog('Invalid Camera Backup', parsed.error, [{ label: 'OK', primary: true }])
          return
        }
        if (activeCam.modelName && parsed.model.toLowerCase() !== activeCam.modelName.trim().toLowerCase()) {
          await deps.showDialog(
            'Camera Model Mismatch',
            `Refusing to restore: this backup is for "${parsed.model}", but the connected camera is "${activeCam.modelName}". Never upload a settings file from another camera model.`,
            [{ label: 'OK', primary: true }],
          )
          return
        }
        const choice = await deps.showDialog(
          'Restore Native Camera Backup',
          `Restore "${file.name}" (${(parsed.size / 1024).toFixed(1)} KB, ${parsed.model}) to your camera?\n\n`
          + 'This overwrites ALL camera settings (not just C1\u2013C7). For best results, run restore as the first action after powering on the camera, and power-cycle the camera afterwards.',
          [{ label: 'Cancel' }, { label: 'Restore Camera', danger: true }],
        )
        if (choice !== 1) return

        const prev = deps.btnNativeRestore.textContent
        deps.btnNativeRestore.disabled = true
        deps.btnNativeRestore.textContent = 'Restoring\u2026'
        try {
          await activeCam.restoreNativeBackup(bytes)
          await deps.showDialog(
            'Camera Backup Restored',
            'Native settings backup uploaded successfully. Power-cycle your camera now so all restored settings take effect.',
            [{ label: 'OK', primary: true }],
          )
        } finally {
          deps.btnNativeRestore.textContent = prev
          deps.btnNativeRestore.disabled = !deps.getCamera()?.connected
        }
      } catch (err) {
        deps.log(`Native restore error: ${err}`)
        await deps.showDialog('Camera Restore Failed', String(err), [{ label: 'OK', primary: true }])
      }
    })
    input.click()
  })

  return { renderBackupList, restoreBackup }
}
