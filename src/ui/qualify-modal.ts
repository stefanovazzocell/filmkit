/**
 * Unified USB Write Qualification modal (FujiKit-compatible evidence).
 *
 * Runs the complete qualification workflow in a single modal:
 *   1. Session test: backup all custom slots (C1–C7, or fewer on smaller bodies), write
 *      "DialIn Test" to the last custom slot, optionally sweep every film sim / WB / grain /
 *      chrome enum (--full), readback, exact restore & full-slot verify.
 *   2. Optional power-cycle restart check: arm the last custom slot, guide power cycle,
 *      reconnect camera right inside the modal, verify persistence, and restore byte-for-byte.
 *   3. Evidence JSON auto-download + on-demand private backup download.
 */

import type { CameraBackend } from '../ptp/backend.ts'
import {
  detectHostString,
  fileSafe,
  formatEvidenceJson,
  formatFileStamp,
  parseQualifyRecord,
  parseSlotBackup,
  runUSBQualification,
  runUSBRestartCheck,
  type SlotBackup,
  type USBQualifyCheck,
  type USBQualifyCoverage,
  type USBQualifyOutcome,
  type USBQualifyRecord,
} from '../ptp/usb-qualify.ts'
import { downloadBlob, el, wireModalDismiss } from './dom.ts'

const QUALIFY_BACKUP_STORAGE_KEY = 'filmkit:last-qualify-backup'
const QUALIFY_RECORD_STORAGE_KEY = 'filmkit:last-qualify-record'

export interface QualifyModalDeps {
  overlay: HTMLElement
  closeBtn: HTMLButtonElement
  statusPillEl: HTMLElement
  stepperEl: HTMLElement
  bodyEl: HTMLElement
  actionsEl: HTMLElement
  dialogOverlay: HTMLElement
  getCamera: () => CameraBackend | null
  getCameraFirmware: () => string
  connectForQualification: () => Promise<{ ok: true } | { ok: false; error: string }>
  disconnectForPowerCycle: () => Promise<void>
  syncAfterQualification: () => Promise<void>
  log: (msg: string) => void
}

type ModalPhase =
  | 'ready'
  | 'running_session'
  | 'arming_restart'
  | 'awaiting_power_cycle'
  | 'reconnecting'
  | 'verifying_restart'
  | 'complete'
  | 'error'

interface SavedSession {
  record: USBQualifyRecord
  backup: SlotBackup
  backupJson: string
}

export function initQualifyModal(deps: QualifyModalDeps): {
  open: () => void
  refreshConnectionState: () => void
} {
  let phase: ModalPhase = 'ready'
  let includeRestart = true
  let fullCoverage = false
  let busy = false
  let currentOutcome: USBQualifyOutcome | null = null
  let lastEvidenceFilename = ''
  let lastBackupFilename = ''
  let errorMessage = ''
  let reconnectNotice = ''
  let liveLines: string[] = []

  function currentTargetLabel(): string {
    return currentOutcome?.record.target || 'last custom slot'
  }

  function isOpen(): boolean {
    return deps.overlay.classList.contains('visible')
  }

  function appendLiveLog(msg: string) {
    deps.log(`[qualify-usb] ${msg}`)
    liveLines.push(msg)
    if (liveLines.length > 14) liveLines = liveLines.slice(-14)
    const logBox = deps.bodyEl.querySelector<HTMLElement>('.qualify-live-log')
    if (logBox) {
      logBox.textContent = liveLines.join('\n')
      logBox.scrollTop = logBox.scrollHeight
    }
  }

  function loadSavedPending(): SavedSession | null {
    try {
      const recRaw = localStorage.getItem(QUALIFY_RECORD_STORAGE_KEY)
      const bkRaw = localStorage.getItem(QUALIFY_BACKUP_STORAGE_KEY)
      if (!recRaw || !bkRaw) return null
      const record = parseQualifyRecord(JSON.parse(recRaw))
      const backup = parseSlotBackup(JSON.parse(bkRaw))
      if (!record || !backup) return null
      if (record.result !== 'restart_pending') return null
      return { record, backup, backupJson: bkRaw }
    } catch {
      return null
    }
  }

  function persistSession(record: USBQualifyRecord, backupJson: string) {
    try {
      localStorage.setItem(QUALIFY_BACKUP_STORAGE_KEY, backupJson)
      localStorage.setItem(QUALIFY_RECORD_STORAGE_KEY, formatEvidenceJson(record))
    } catch {
      // Non-fatal after initial keepBackup barrier
    }
  }

  function triggerEvidenceDownload(record: USBQualifyRecord, includeResultSuffix: boolean) {
    const stamp = formatFileStamp()
    const baseName = `qualify-${fileSafe(record.model)}-${record.firmware}-${stamp}`
    const filename = includeResultSuffix
      ? `${baseName}-${record.result}.evidence.json`
      : `${baseName}.evidence.json`
    lastEvidenceFilename = filename
    lastBackupFilename = `${baseName}.json`
    downloadBlob(
      new Blob([formatEvidenceJson(record)], { type: 'application/json' }),
      filename,
    )
    appendLiveLog(`result: ${record.result} (${record.model} ${record.firmware}) · downloaded ${filename}`)
  }

  function updateStatusPill() {
    const cam = deps.getCamera()
    const connected = Boolean(cam?.connected)
    deps.statusPillEl.className = `qualify-status-pill ${connected ? 'connected' : 'disconnected'}`
    if (connected && cam) {
      const fw = deps.getCameraFirmware()
      deps.statusPillEl.textContent = fw ? `${cam.modelName} ${fw} · Connected` : `${cam.modelName} · Connected`
    } else {
      deps.statusPillEl.textContent = 'Camera Disconnected'
    }
  }

  function renderStepper() {
    deps.stepperEl.replaceChildren()
    const targetSuffix = currentOutcome?.record.target ? ` (${currentOutcome.record.target})` : ''
    const steps: Array<{ label: string; state: 'done' | 'active' | 'pending' | 'skipped' }> = [
      { label: `1. Session Test${targetSuffix}`, state: 'pending' },
      { label: '2. Power Cycle', state: 'pending' },
      { label: '3. Verify & Finish', state: 'pending' },
    ]

    if (phase === 'ready') {
      steps[0].state = 'active'
      if (!includeRestart) steps[1].state = 'skipped'
    } else if (phase === 'running_session') {
      steps[0].state = 'active'
      if (!includeRestart) steps[1].state = 'skipped'
    } else if (phase === 'arming_restart' || phase === 'awaiting_power_cycle' || phase === 'reconnecting') {
      steps[0].state = 'done'
      steps[1].state = 'active'
    } else if (phase === 'verifying_restart') {
      steps[0].state = 'done'
      steps[1].state = 'done'
      steps[2].state = 'active'
    } else if (phase === 'complete') {
      steps[0].state = 'done'
      if (currentOutcome?.record.result === 'qualified') {
        steps[1].state = 'done'
        steps[2].state = 'done'
      } else if (currentOutcome?.record.result === 'passed_current_session') {
        steps[1].state = 'skipped'
        steps[2].state = 'done'
      } else {
        steps[2].state = 'active'
      }
    }

    for (const s of steps) {
      deps.stepperEl.appendChild(el('div', s.label, `qualify-step ${s.state}`))
    }
  }

  function formatCheckBadge(result: string): string {
    if (result === 'passed') return 'Passed'
    if (result === 'failed') return 'Failed'
    if (result === 'not_run') return 'Skipped'
    return result
  }

  function renderChecksList(record: USBQualifyRecord): HTMLElement {
    const list = el('ul', undefined, 'qualify-checks')
    const entries: Array<[string, USBQualifyCheck]> = [
      ['Slot Write', record.checks.write],
      ['Readback', record.checks.readback],
      ['Exact Restore', record.checks.exact_restore],
      ['Power-Cycle Persistence', record.checks.restart_persistence],
    ]
    for (const [name, check] of entries) {
      const li = el('li')
      li.appendChild(el('span', formatCheckBadge(check.result), `qualify-check-badge ${check.result}`))
      li.appendChild(el('strong', `${name}: `))
      li.append(check.detail)
      list.appendChild(li)
    }
    return list
  }

  function renderCoverageSummary(coverage: USBQualifyCoverage): HTMLElement {
    const groups: Array<[string, USBQualifyCoverage['film_simulations']]> = [
      ['film simulations', coverage.film_simulations],
      ['white balances', coverage.white_balances],
      ['grain', coverage.grain],
      ['color chrome', coverage.color_chrome],
      ['color chrome FX blue', coverage.color_chrome_fx_blue],
    ]
    const passedCount = groups.reduce((acc, [, g]) => acc + g.passed.length, 0)
    const failedItems = groups.flatMap(([name, g]) => g.failed.map(f => `${name}: ${f}`))

    const box = el('div', undefined, 'qualify-notice')
    const head = el('p')
    head.appendChild(el('span', formatCheckBadge(coverage.result), `qualify-check-badge ${coverage.result}`))
    head.appendChild(el('strong', 'Full enum coverage: '))
    head.append(
      `${passedCount} value${passedCount === 1 ? '' : 's'} passed`
      + (failedItems.length > 0 ? ` · ${failedItems.length} not accepted` : '')
      + (coverage.skipped.length > 0 ? ` · ${coverage.skipped.length} skipped` : ''),
    )
    box.appendChild(head)

    if (failedItems.length > 0 || coverage.skipped.length > 0) {
      const list = el('ul', undefined, 'qualify-checks')
      for (const item of failedItems.slice(0, 8)) {
        const li = el('li')
        li.appendChild(el('span', 'Failed', 'qualify-check-badge failed'))
        li.append(item)
        list.appendChild(li)
      }
      if (failedItems.length > 8) {
        list.appendChild(el('li', `…and ${failedItems.length - 8} more (see evidence JSON).`))
      }
      for (const note of coverage.skipped) {
        const li = el('li')
        li.appendChild(el('span', 'Skipped', 'qualify-check-badge not_run'))
        li.append(note)
        list.appendChild(li)
      }
      box.appendChild(list)
    }

    return box
  }

  function makeBtn(label: string, onClick: () => void, opts?: { primary?: boolean; disabled?: boolean }): HTMLButtonElement {
    const btn = document.createElement('button')
    btn.textContent = label
    if (opts?.primary) btn.classList.add('primary')
    if (opts?.disabled) btn.disabled = true
    btn.addEventListener('click', onClick)
    return btn
  }

  function render() {
    updateStatusPill()
    renderStepper()
    deps.closeBtn.disabled = busy
    deps.bodyEl.replaceChildren()
    deps.actionsEl.replaceChildren()

    const connected = Boolean(deps.getCamera()?.connected)

    if (phase === 'ready') {
      const intro = el('p')
      intro.append('Tests USB custom-slot writes on your camera\'s ')
      intro.appendChild(el('strong', 'last custom slot'))
      intro.append(' (C7 on 7-slot bodies, or the highest slot on smaller bodies) and downloads a ')
      const fujikitLink = document.createElement('a')
      fujikitLink.href = 'https://github.com/maam00/fujikit'
      fujikitLink.target = '_blank'
      fujikitLink.rel = 'noopener noreferrer'
      fujikitLink.textContent = 'FujiKit'
      intro.appendChild(fujikitLink)
      intro.append('-compatible evidence JSON:')
      deps.bodyEl.appendChild(intro)

      const list = el('ol')
      for (const item of [
        'Backs up all custom slots locally before writing anything.',
        'Writes "DialIn Test" into the last custom slot and reads back a fresh snapshot.',
        'Restores the last custom slot from the backup and compares all slots byte-for-byte.',
        'Optionally arms that slot for one power cycle to verify persistence across restarts.',
      ]) {
        list.appendChild(el('li', item))
      }
      deps.bodyEl.appendChild(list)

      const optLabel = el('label', undefined, 'qualify-option-row')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = includeRestart
      checkbox.addEventListener('change', () => {
        includeRestart = checkbox.checked
        renderStepper()
      })
      optLabel.appendChild(checkbox)
      optLabel.append('Include power-cycle restart check (needed for full "qualified" evidence)')
      deps.bodyEl.appendChild(optLabel)

      const fullLabel = el('label', undefined, 'qualify-option-row')
      const fullCheckbox = document.createElement('input')
      fullCheckbox.type = 'checkbox'
      fullCheckbox.checked = fullCoverage
      fullCheckbox.addEventListener('change', () => {
        fullCoverage = fullCheckbox.checked
      })
      fullLabel.appendChild(fullCheckbox)
      fullLabel.append('Full enum coverage (slower — tests every film simulation, WB, grain, and chrome value)')
      deps.bodyEl.appendChild(fullLabel)

      const savedPending = loadSavedPending()
      if (savedPending) {
        const savedTarget = savedPending.record.target || 'last custom slot'
        const resumeBox = el('div', undefined, 'qualify-notice')
        const p = el('p')
        p.appendChild(el('strong', 'Pending restart check found: '))
        p.append(`${savedPending.record.model} ${savedPending.record.firmware} (${savedTarget} armed for power cycle). `)
        p.append('Turn the camera off and back on, then resume directly.')
        resumeBox.appendChild(p)
        deps.bodyEl.appendChild(resumeBox)
        deps.actionsEl.appendChild(makeBtn('Resume Pending Restart Check', () => {
          currentOutcome = {
            record: savedPending.record,
            backup: savedPending.backup,
            backupJson: savedPending.backupJson,
            ok: true,
          }
          includeRestart = true
          reconnectNotice = ''
          phase = 'awaiting_power_cycle'
          render()
        }))
      }

      if (!connected) {
        const notice = el('p', 'Connect your camera in USB RAW CONV./BACKUP RESTORE mode to begin.', 'qualify-notice')
        deps.bodyEl.appendChild(notice)
        deps.actionsEl.appendChild(makeBtn('Connect Camera', () => { void handleConnectInReady() }, { primary: true }))
      } else {
        deps.actionsEl.appendChild(makeBtn('Start Compatibility Test', () => { void runStep1() }, { primary: true }))
      }
      return
    }

    if (phase === 'running_session' || phase === 'arming_restart' || phase === 'reconnecting' || phase === 'verifying_restart') {
      const target = currentTargetLabel()
      const titles: Record<string, string> = {
        running_session: fullCoverage
          ? 'Running session test + full enum coverage on last custom slot (backup → write → sweep → restore)…'
          : 'Running session test on last custom slot (backup → write → readback → restore)…',
        arming_restart: `Session test passed! Arming ${target} with test look for power-cycle check…`,
        reconnecting: 'Reconnecting to camera over WebUSB…',
        verifying_restart: `Verifying ${target} persistence across power cycle & restoring ${target}…`,
      }
      const p = el('p', undefined, 'qualify-running-status')
      p.appendChild(el('span', undefined, 'qualify-spinner'))
      p.append(titles[phase])
      deps.bodyEl.appendChild(p)

      const logBox = el('pre', liveLines.join('\n') || 'Starting…', 'qualify-live-log')
      deps.bodyEl.appendChild(logBox)
      return
    }

    if (phase === 'awaiting_power_cycle' && currentOutcome) {
      const target = currentTargetLabel()
      const banner = el('div', undefined, 'qualify-result-banner pending')
      banner.appendChild(el('strong', `${target} Armed — Power-Cycle Your Camera`))
      banner.append(` (${currentOutcome.record.model} ${currentOutcome.record.firmware})`)
      deps.bodyEl.appendChild(banner)

      const instructions = el('ol')
      const li1 = el('li')
      li1.append('Switch your camera ')
      li1.appendChild(el('strong', 'OFF'))
      li1.append(', wait 2 seconds, and switch it back ')
      li1.appendChild(el('strong', 'ON'))
      li1.append(' (in ')
      li1.appendChild(el('code', 'USB RAW CONV./BACKUP RESTORE'))
      li1.append(' mode).')
      instructions.appendChild(li1)

      const li2 = el('li')
      li2.append('Click ')
      li2.appendChild(el('strong', connected ? `Verify & Restore ${target}` : `Reconnect & Verify ${target}`))
      li2.append(` below. FilmKit will reconnect right here, verify ${target} survived the restart, restore your original ${target}, and download the final evidence JSON.`)
      instructions.appendChild(li2)
      deps.bodyEl.appendChild(instructions)

      if (reconnectNotice) {
        deps.bodyEl.appendChild(el('p', reconnectNotice, 'qualify-notice'))
      }

      deps.bodyEl.appendChild(renderChecksList(currentOutcome.record))
      if (currentOutcome.record.coverage) {
        deps.bodyEl.appendChild(renderCoverageSummary(currentOutcome.record.coverage))
      }

      deps.actionsEl.appendChild(makeBtn('Download Private Backup', () => {
        if (!currentOutcome) return
        downloadBlob(
          new Blob([currentOutcome.backupJson], { type: 'application/json' }),
          lastBackupFilename || `qualify-${fileSafe(currentOutcome.record.model)}-${currentOutcome.record.firmware}.json`,
        )
      }))
      deps.actionsEl.appendChild(makeBtn(
        connected ? `Verify & Restore ${target}` : `Reconnect & Verify ${target}`,
        () => { void handleReconnectAndVerify() },
        { primary: true },
      ))
      return
    }

    if (phase === 'complete' && currentOutcome) {
      const { record } = currentOutcome
      const bannerClass = record.result === 'qualified'
        ? 'passed'
        : record.result === 'passed_current_session'
          ? 'passed'
          : 'failed'
      const bannerLabel = record.result === 'qualified'
        ? 'Qualified — All Checks Passed'
        : record.result === 'passed_current_session'
          ? 'Passed Current Session (Restart Check Not Run)'
          : 'Not Qualified'

      const banner = el('div', undefined, `qualify-result-banner ${bannerClass}`)
      banner.appendChild(el('strong', bannerLabel))
      banner.append(` · ${record.model} ${record.firmware} (${record.target})`)
      deps.bodyEl.appendChild(banner)

      if (lastEvidenceFilename) {
        const dl = el('p')
        dl.append('Evidence downloaded: ')
        dl.appendChild(el('code', lastEvidenceFilename))
        deps.bodyEl.appendChild(dl)
      }

      deps.bodyEl.appendChild(renderChecksList(record))
      if (record.coverage) {
        deps.bodyEl.appendChild(renderCoverageSummary(record.coverage))
      }

      deps.actionsEl.appendChild(makeBtn('Download Evidence JSON', () => {
        if (!currentOutcome) return
        downloadBlob(
          new Blob([formatEvidenceJson(currentOutcome.record)], { type: 'application/json' }),
          lastEvidenceFilename || `qualify-${fileSafe(record.model)}-${record.firmware}.evidence.json`,
        )
      }))
      deps.actionsEl.appendChild(makeBtn('Download Private Backup', () => {
        if (!currentOutcome) return
        downloadBlob(
          new Blob([currentOutcome.backupJson], { type: 'application/json' }),
          lastBackupFilename || `qualify-${fileSafe(record.model)}-${record.firmware}.json`,
        )
      }))
      if (record.result === 'passed_current_session') {
        deps.actionsEl.appendChild(makeBtn('Continue to Restart Check', () => {
          void armRestartFromCurrentOutcome()
        }, { primary: true }))
      }
      return
    }

    if (phase === 'error') {
      const banner = el('div', undefined, 'qualify-result-banner failed')
      banner.appendChild(el('strong', 'Compatibility Test Aborted'))
      deps.bodyEl.appendChild(banner)
      deps.bodyEl.appendChild(el('p', errorMessage || 'An unexpected error occurred.'))
      if (liveLines.length > 0) {
        deps.bodyEl.appendChild(el('pre', liveLines.join('\n'), 'qualify-live-log'))
      }
      deps.actionsEl.appendChild(makeBtn('Start Over', () => {
        phase = 'ready'
        errorMessage = ''
        render()
      }, { primary: true }))
    }
  }

  async function handleConnectInReady() {
    if (busy) return
    busy = true
    phase = 'reconnecting'
    liveLines = ['Connecting to camera…']
    render()
    try {
      const res = await deps.connectForQualification()
      if (!res.ok) {
        phase = 'ready'
        return
      }
      await deps.syncAfterQualification()
      phase = 'ready'
    } catch (err) {
      errorMessage = String(err)
      phase = 'error'
    } finally {
      busy = false
      render()
    }
  }

  async function runStep1() {
    const cam = deps.getCamera()
    if (!cam?.connected || busy) return
    busy = true
    liveLines = []
    currentOutcome = null
    errorMessage = ''
    reconnectNotice = ''
    phase = 'running_session'
    render()

    try {
      const outcome = await cam.withExclusiveSlotIO((io) =>
        runUSBQualification(io, {
          qualifyUnverifiedFirmware: true,
          full: fullCoverage,
          host: detectHostString(),
          keepBackup: (_bk, json) => {
            localStorage.setItem(QUALIFY_BACKUP_STORAGE_KEY, json)
          },
          log: appendLiveLog,
        }),
      )

      currentOutcome = outcome
      persistSession(outcome.record, outcome.backupJson)

      if (outcome.ok && includeRestart) {
        await armRestartInternal(cam, outcome)
      } else {
        triggerEvidenceDownload(outcome.record, false)
        phase = 'complete'
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err)
      appendLiveLog(`aborted: ${errorMessage}`)
      phase = 'error'
    } finally {
      busy = false
      render()
    }
  }

  async function armRestartFromCurrentOutcome() {
    const cam = deps.getCamera()
    if (!cam?.connected || !currentOutcome || busy) return
    busy = true
    includeRestart = true
    reconnectNotice = ''
    render()
    try {
      await armRestartInternal(cam, currentOutcome)
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err)
      appendLiveLog(`aborted: ${errorMessage}`)
      phase = 'error'
    } finally {
      busy = false
      render()
    }
  }

  async function armRestartInternal(cam: CameraBackend, prev: USBQualifyOutcome) {
    phase = 'arming_restart'
    render()

    const armed = await cam.withExclusiveSlotIO((io) =>
      runUSBRestartCheck(io, {
        record: prev.record,
        backup: prev.backup,
        backupJson: prev.backupJson,
        qualifyUnverifiedFirmware: true,
        log: appendLiveLog,
      }),
    )

    currentOutcome = armed
    persistSession(armed.record, armed.backupJson)

    if (armed.record.result === 'restart_pending') {
      const stamp = formatFileStamp()
      lastBackupFilename = `qualify-${fileSafe(armed.record.model)}-${armed.record.firmware}-${stamp}.json`
      // Release the USB session cleanly so the user can power-cycle without heartbeat errors
      await deps.disconnectForPowerCycle()
      phase = 'awaiting_power_cycle'
    } else {
      triggerEvidenceDownload(armed.record, true)
      phase = 'complete'
    }
  }

  async function handleReconnectAndVerify() {
    if (!currentOutcome || busy) return
    busy = true
    reconnectNotice = ''

    try {
      let cam = deps.getCamera()
      if (!cam?.connected) {
        phase = 'reconnecting'
        appendLiveLog('waiting for camera selection over WebUSB…')
        render()
        const res = await deps.connectForQualification()
        if (!res.ok) {
          const target = currentTargetLabel()
          reconnectNotice = res.error === 'cancelled'
            ? `Camera selection was cancelled. Power the camera back on and click Reconnect & Verify ${target}.`
            : `Could not reconnect (${res.error}). Make sure the camera is back on in USB RAW CONV./BACKUP RESTORE mode, then try again.`
          phase = 'awaiting_power_cycle'
          return
        }
        cam = deps.getCamera()
      }

      if (!cam?.connected) {
        reconnectNotice = 'Camera did not finish connecting. Please try again.'
        phase = 'awaiting_power_cycle'
        return
      }

      phase = 'verifying_restart'
      render()

      const done = await cam.withExclusiveSlotIO((io) =>
        runUSBRestartCheck(io, {
          record: currentOutcome!.record,
          backup: currentOutcome!.backup,
          backupJson: currentOutcome!.backupJson,
          qualifyUnverifiedFirmware: true,
          log: appendLiveLog,
        }),
      )

      currentOutcome = done
      persistSession(done.record, done.backupJson)
      triggerEvidenceDownload(done.record, true)
      await deps.syncAfterQualification()
      phase = 'complete'
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err)
      appendLiveLog(`restart check aborted: ${errorMessage}`)
      phase = 'error'
    } finally {
      busy = false
      render()
    }
  }

  function open() {
    if (!busy) {
      if (phase === 'complete' || phase === 'error') {
        phase = 'ready'
        errorMessage = ''
        reconnectNotice = ''
        liveLines = []
      }
    }
    deps.overlay.classList.add('visible')
    render()
  }

  function close() {
    if (busy) return
    deps.overlay.classList.remove('visible')
  }

  function refreshConnectionState() {
    if (!isOpen()) return
    updateStatusPill()
    if (!busy && (phase === 'ready' || phase === 'awaiting_power_cycle')) {
      render()
    }
  }

  wireModalDismiss(deps.overlay, deps.closeBtn, deps.dialogOverlay, close)

  return { open, refreshConnectionState }
}
