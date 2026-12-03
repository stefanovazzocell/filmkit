import { FujiCamera, CancelledError, type ConvertOptions, type RawProp } from './ptp/session.ts'
import type { CameraBackend } from './ptp/backend.ts'
import { USBTransport } from './ptp/transport.ts'
import { FujiPropNames } from './ptp/constants.ts'
import { initQualifyModal } from './ui/qualify-modal.ts'
import {
  FilmSimLabels,
  NO_COLOR_SIMS,
  MONOCHROME_TONE_SIMS,
  WBMode, WBModeLabels,
  clampKelvin,
  evThirdStepToMillistops,
  DynRange, DynRangeLabels,
  GrainStrengthLabels,
  GrainSizeLabels,
  ColorChromeLabels,
  ColorChromeFxBlueLabels,
  SmoothSkinLabels,
  DRangePriority, DRangePriorityLabels,
  FileType, FileTypeLabels,
  ImageSize, ImageSizeLabels,
  ImageQuality, ImageQualityLabels,
  ColorSpace, ColorSpaceLabels,
  CONTAINER_INFO, detectImageContainer, fileTypeToContainer,
} from './profile/enums.ts'
import { patchProfile, isXProcessor5, getCapturedMaxDR, D185Idx, readD185Param, readIOPCode, type ConversionParams } from './profile/d185.ts'
import { parseFpXml, serializeFp1Xml } from './profile/fp-xml.ts'
import { createShiftPad } from './ui/shift-pad.ts'
import {
  cullKey,
  loadCullMap,
  saveCullMap,
  matchesCullFilter,
  type CullEntry,
  type CullFilter,
} from './folder-cull.ts'
import {
  cameraProfileToUIValues,
  translateUIToPresetProps,
  PRESET_DEFAULTS,
  sanitizePresetName,
  sanitizePresetValues,
  type PresetUIValues,
} from './profile/preset-translate.ts'
import { parseTextPreset, FIELD_LABELS } from './parse-text-preset.ts'
import { parseRecipeUrlHash } from './preset-url.ts'
import { PreviewCache } from './util/preview-cache.ts'
import { parseJpegExif, formatExifSummary, type ExifSummary } from './util/exif.ts'
import { extractRafThumbnail, isValidRafBuffer } from './util/raf-thumb.ts'
import { buildBackupFromStore, parseBackupJson } from './backup-store.ts'
import { runBatchConvert } from './batch.ts'
import {
  el,
  downloadBlob,
  downloadJsonFile,
  isEditableTarget,
  wireModalDismiss,
  createDialogController,
  createToastController,
} from './ui/dom.ts'
import {
  DEFAULT_ZEBRA_HI,
  DEFAULT_ZEBRA_LO,
  renderHistogram,
  renderZebraOverlay,
} from './ui/image-analysis.ts'
import { buildPreWriteDiffNode, grainLabel } from './ui/preset-diff.ts'
import { initBackupPanel } from './ui/backup-panel.ts'
import { initRecipeCardModal } from './ui/recipe-card-modal.ts'
import { initRecipeLibraryModal } from './ui/recipe-library-modal.ts'
import { initPwaUpdater } from './ui/pwa.ts'
import {
  type PresetStore, type WorkingPreset,
  createStoreFromScan, createEmptyStore,
  getUnslottedIds, isAnythingDirty, getDirtySlots, valuesChanged,
  swapSlots, copyToLocal, copyToSlot,
  addLocalPreset, removePreset, saveLocalPresets,
  setRafPreset, hasLocalDuplicate, getLocalNames,
} from './preset-store.ts'

// ==========================================================================
// DOM
// ==========================================================================

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

// Left sidebar & desktop edge resize rails
const appEl = document.querySelector('.app') as HTMLElement
const edgeRailLeft = $('edge-rail-left')
const edgeRailRight = $('edge-rail-right')
const btnToggleLeft = $<HTMLButtonElement>('btn-toggle-left')
const btnToggleRight = $<HTMLButtonElement>('btn-toggle-right')
const statusEl = $('status')
const cameraNameEl = $('camera-name')
const cameraBatteryEl = $('camera-battery')
const btnConnect = $<HTMLButtonElement>('btn-connect')
const btnDisconnect = $<HTMLButtonElement>('btn-disconnect')
const browserWarning = $('browser-warning')
const btnSelectRaf = $<HTMLButtonElement>('btn-select-raf')
const btnOpenFolder = $<HTMLButtonElement>('btn-open-folder')
const folderNavEl = $('folder-nav')
const btnFolderFirst = $<HTMLButtonElement>('btn-folder-first')
const btnFolderPrev = $<HTMLButtonElement>('btn-folder-prev')
const btnFolderNext = $<HTMLButtonElement>('btn-folder-next')
const btnFolderLast = $<HTMLButtonElement>('btn-folder-last')
const folderCounterEl = $('folder-counter')
const recentDetailsEl = $<HTMLDetailsElement>('recent-details')
const recentFilesEl = $('recent-files')
const sidebarBottomBar = $('sidebar-bottom-bar')
const autoRenderRow = $('auto-render-row')
const autoRenderCheckbox = $<HTMLInputElement>('auto-render')
const btnRender = $<HTMLButtonElement>('btn-render')
const btnFullRender = $<HTMLButtonElement>('btn-full-render')
const outputSummaryPill = $<HTMLButtonElement>('output-summary-pill')
const btnSettings = $<HTMLButtonElement>('btn-settings')
const btnShortcuts = $<HTMLButtonElement>('btn-shortcuts')
const shortcutsOverlay = $('shortcuts-overlay')
const shortcutsClose = $<HTMLButtonElement>('shortcuts-close')
const settingsOverlay = $('settings-overlay')
const settingsClose = $<HTMLButtonElement>('settings-close')
const settingsTabsEl = $('settings-tabs')
const settingsBackupCamNote = $('settings-backup-cam-note')
const settingsDiagCamNote = $('settings-diag-cam-note')
const btnSnapshotBackup = $<HTMLButtonElement>('btn-snapshot-backup')
const btnExportBackup = $<HTMLButtonElement>('btn-export-backup')
const btnImportBackup = $<HTMLButtonElement>('btn-import-backup')
const btnNativeBackup = $<HTMLButtonElement>('btn-native-backup')
const btnNativeRestore = $<HTMLButtonElement>('btn-native-restore')
const backupListEl = $('backup-list')
const diagListEl = $('diag-list')
const btnCopySupport = $<HTMLButtonElement>('btn-copy-support')
const btnClearHistory = $<HTMLButtonElement>('btn-clear-history')
const btnClearCustomRecipes = $<HTMLButtonElement>('btn-clear-custom-recipes')
const btnResetSettings = $<HTMLButtonElement>('btn-reset-settings')
const recipeOverlay = $('recipe-overlay')
const recipeClose = $<HTMLButtonElement>('recipe-close')
const btnSaveToLibrary = $<HTMLButtonElement>('btn-save-to-library')
const recipeSearchInput = $<HTMLInputElement>('recipe-search')
const recipeSimFilter = $<HTMLSelectElement>('recipe-sim-filter')
const recipeChipsEl = $('recipe-chips')
const recipeGridEl = $('recipe-grid')
const presetListEl = $('preset-list')
const savePresetWrap = $('save-preset-wrap')
const btnSavePresets = $<HTMLButtonElement>('btn-save-preset')

// Right sidebar — preset bar
const presetBarName = $<HTMLInputElement>('preset-bar-name')
const presetDirtyEl = $('preset-dirty')
const btnResetAsShot = $<HTMLButtonElement>('btn-reset-as-shot')
const btnRevertPreset = $<HTMLButtonElement>('btn-revert-preset')
const tryBarActions = $('try-bar-actions')
const btnTryAddLocal = $<HTMLButtonElement>('btn-try-add-local')
const trySlotSelect = $<HTMLSelectElement>('try-slot-select')
const btnTryDismiss = $<HTMLButtonElement>('btn-try-dismiss')
const offlineControlsHint = $('offline-controls-hint')
const wbShiftToggle = $<HTMLButtonElement>('wb-shift-toggle')
const wbShiftPadWrap = $('wb-shift-pad-wrap')
const drpLockNote = $('drp-lock-note')
const lensModOptGroup = $('lens-mod-opt-group')

// Canvas
const resultPanel = $('result-panel')
const previewStage = $('preview-stage')
const resultImg = $<HTMLImageElement>('result-img')
const compareClip = $('compare-clip')
const compareOverlayImg = $<HTMLImageElement>('compare-overlay-img')
const splitDivider = $('split-divider')
const splitLabelLeft = $('split-label-left')
const splitLabelRight = $('split-label-right')
const previewStatus = $('preview-status')
const canvasEmpty = $('canvas-empty')
const emptyDisconnectedEl = $('empty-disconnected')
const emptyConnectedEl = $('empty-connected')
const btnEmptyConnect = $<HTMLButtonElement>('btn-empty-connect')
const btnEmptyLibrary = $<HTMLButtonElement>('btn-empty-library')
const btnEmptyRaf = $<HTMLButtonElement>('btn-empty-raf')
const btnEmptyFolder = $<HTMLButtonElement>('btn-empty-folder')
const compareToggle = $('compare-toggle')
const compareOriginal = $('compare-original')
const compareConverted = $('compare-converted')
const compareSplit = $('compare-split')
const btnPinA = $<HTMLButtonElement>('btn-pin-a')
const btnZebra = $<HTMLButtonElement>('btn-zebra')
const btnRecipeCard = $<HTMLButtonElement>('btn-recipe-card')
const recipeCardOverlay = $('recipe-card-overlay')
const recipeCardClose = $<HTMLButtonElement>('recipe-card-close')
const recipeCardCanvas = $<HTMLCanvasElement>('recipe-card-canvas')
const cardThemeSelect = $<HTMLSelectElement>('card-theme')
const cardBorderSelect = $<HTMLSelectElement>('card-border')
const cardFontSelect = $<HTMLSelectElement>('card-font')
const cardLoadFontsBtn = $<HTMLButtonElement>('card-load-fonts')
const cardCaptionInput = $<HTMLInputElement>('card-caption')
const cardShowSim = $<HTMLInputElement>('card-show-sim')
const cardShowSettings = $<HTMLInputElement>('card-show-settings')
const cardShowExif = $<HTMLInputElement>('card-show-exif')
const cardShowCamera = $<HTMLInputElement>('card-show-camera')
const cardDownloadBtn = $<HTMLButtonElement>('card-download')
const zebraCanvas = $<HTMLCanvasElement>('zebra-overlay')
const zebraHiColorInput = $<HTMLInputElement>('zebra-hi-color')
const zebraLoColorInput = $<HTMLInputElement>('zebra-lo-color')
const originalBadge = $('original-badge')
const zoomPill = $<HTMLButtonElement>('zoom-pill')
const exifStrip = $('exif-strip')
const filmstripWrap = $('filmstrip-wrap')
const filmstripToggle = $<HTMLButtonElement>('filmstrip-toggle')
const filmstripList = $('filmstrip-list')
const btnBatchConvert = $<HTMLButtonElement>('btn-batch-convert')
const btnLoadSidecar = $<HTMLButtonElement>('btn-load-sidecar')
const filmstripMoreAnchor = $('filmstrip-more-anchor')
const btnFilmstripMore = $<HTMLButtonElement>('btn-filmstrip-more')
const filmstripFiltersEl = $('filmstrip-filters')
const btnCullPick = $<HTMLButtonElement>('btn-cull-pick')
const btnCullReject = $<HTMLButtonElement>('btn-cull-reject')
const cullStarsEl = $('cull-stars')
const batchOverlay = $('batch-overlay')
const batchRecipeSelect = $<HTMLSelectElement>('batch-recipe')
const batchScopeSelect = $<HTMLSelectElement>('batch-scope')
const batchSubfolderInput = $<HTMLInputElement>('batch-subfolder')
const batchConflictSelect = $<HTMLSelectElement>('batch-conflict')
const batchProgressWrap = $('batch-progress-wrap')
const batchProgress = $<HTMLProgressElement>('batch-progress')
const batchStatusEl = $('batch-status')
const batchCancelBtn = $<HTMLButtonElement>('batch-cancel')
const batchStartBtn = $<HTMLButtonElement>('batch-start')
const histogramSection = $('histogram-section')
const histogramCanvas = $<HTMLCanvasElement>('histogram-canvas')

// Needs-render indicator
const needsRenderText = $('needs-render-text')

// Debug
const logEl = $('log')
const btnCopyLog = $<HTMLButtonElement>('btn-copy-log')
const btnClearLog = $<HTMLButtonElement>('btn-clear-log')
const btnScanProps = $<HTMLButtonElement>('btn-scan-props')
const btnQualifyUsb = $<HTMLButtonElement>('btn-qualify-usb')
const qualifyOverlay = $('qualify-overlay')
const qualifyCloseBtn = $<HTMLButtonElement>('qualify-close')
const qualifyStatusPill = $('qualify-status-pill')
const qualifyStepper = $('qualify-stepper')
const qualifyBody = $('qualify-body')
const qualifyActions = $('qualify-actions')

// Loading overlay
const loadingOverlay = $('loading-overlay')
const loadingText = $('loading-text')

// Dialog overlay
const dialogOverlay = $('dialog-overlay')
const dialogTitle = $('dialog-title')
const dialogMessage = $('dialog-message')
const dialogActions = $('dialog-actions')

// Paste import overlay
const pasteOverlay = $('paste-overlay')
const pasteNameInput = $<HTMLInputElement>('paste-name')
const pasteTextarea = $<HTMLTextAreaElement>('paste-text')
const pasteCancelBtn = $<HTMLButtonElement>('paste-cancel')
const pasteImportBtn = $<HTMLButtonElement>('paste-import')

// Selects
const filmSimSelect   = $<HTMLSelectElement>('film-sim')
const wbModeSelect    = $<HTMLSelectElement>('wb-mode')
const dynRangeSelect  = $<HTMLSelectElement>('dynamic-range')
const dRangePriSelect = $<HTMLSelectElement>('d-range-priority')
const grainStrengthSelect = $<HTMLSelectElement>('grain-strength')
const grainSizeSelect    = $<HTMLSelectElement>('grain-size')
const grainSizeGroup     = $('grain-size-group')
const colorChromeSelect = $<HTMLSelectElement>('color-chrome')
const lensModOptSelect  = $<HTMLSelectElement>('lens-mod-opt')
const ccFxBlueSelect  = $<HTMLSelectElement>('color-chrome-fx-blue')
const smoothSkinSelect = $<HTMLSelectElement>('smooth-skin')

// Preview & Output selects
const previewModeSelect      = $<HTMLSelectElement>('preview-mode')
const outputFormatSelect     = $<HTMLSelectElement>('output-format')
const outputSizeSelect       = $<HTMLSelectElement>('output-size')
const outputSizeHint         = $('output-size-hint')
const outputQualitySelect    = $<HTMLSelectElement>('output-quality')
const outputQualityGroup     = $('output-quality-group')
const outputColorSpaceSelect = $<HTMLSelectElement>('output-colorspace')

const wbColorTempGroup = $('wb-color-temp-group')

const colorGroup = $('color-group')
const monoWCGroup = $('mono-wc-group')
const monoMGGroup = $('mono-mg-group')

const sliders = {
  highlights:      { input: $<HTMLInputElement>('highlights'),       display: $('highlights-val') },
  shadows:         { input: $<HTMLInputElement>('shadows'),          display: $('shadows-val') },
  color:           { input: $<HTMLInputElement>('color'),            display: $('color-val') },
  monoWC:          { input: $<HTMLInputElement>('mono-wc'),          display: $('mono-wc-val') },
  monoMG:          { input: $<HTMLInputElement>('mono-mg'),          display: $('mono-mg-val') },
  sharpness:       { input: $<HTMLInputElement>('sharpness'),        display: $('sharpness-val') },
  noiseReduction:  { input: $<HTMLInputElement>('noise-reduction'),  display: $('noise-reduction-val') },
  clarity:         { input: $<HTMLInputElement>('clarity'),          display: $('clarity-val') },
  exposure:        { input: $<HTMLInputElement>('exposure'),         display: $('exposure-val') },
  wbColorTemp:     { input: $<HTMLInputElement>('wb-color-temp'),    display: $('wb-color-temp-val') },
  wbShiftR:        { input: $<HTMLInputElement>('wb-shift-r'),       display: $('wb-shift-r-val') },
  wbShiftB:        { input: $<HTMLInputElement>('wb-shift-b'),       display: $('wb-shift-b-val') },
}

// ==========================================================================
// State
// ==========================================================================

let camera: CameraBackend | null = null
let rafData: ArrayBuffer | null = null
let rafFileName = ''
let resultBlobUrl: string | null = null
let originalBlobUrl: string | null = null
let showingOriginal = false
let lastRenderedSettings: ConversionParams | null = null

// Recent files — FileSystemFileHandles persisted in IndexedDB, thumbnails in localStorage
interface RecentFile {
  name: string
  handle: FileSystemFileHandle | null  // null if handle couldn't be restored
  data: ArrayBuffer | null             // cached in memory for current session
  thumbDataUrl: string
}
const MAX_RECENT = 5
const RECENT_KEY = 'filmkit:recent-files'
const IDB_NAME = 'filmkit'
const IDB_STORE = 'file-handles'
let recentFiles: RecentFile[] = []

// Preset state — keyed by preset ID, not name
let store: PresetStore = createEmptyStore()
let activeId: string | null = null
let tryingRecipeName: string | null = null
let capturedMaxDR: number | null = null
let workingCopies: Map<string, WorkingPreset> = new Map()

// Drag state — stores the preset ID being dragged
let draggedId: string | null = null

// Debounced localStorage save for local presets
let saveLocalTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSaveLocal() {
  if (saveLocalTimer) clearTimeout(saveLocalTimer)
  saveLocalTimer = setTimeout(() => saveLocalPresets(store, workingCopies), 500)
}
function flushSaveLocal() {
  if (saveLocalTimer) { clearTimeout(saveLocalTimer); saveLocalTimer = null }
  saveLocalPresets(store, workingCopies)
}

// ==========================================================================
// Loading overlay
// ==========================================================================

function showLoading(msg: string) {
  loadingText.textContent = msg
  loadingOverlay.classList.add('visible')
}

function hideLoading() {
  loadingOverlay.classList.remove('visible')
}

// ==========================================================================
// Dialog & Toast
// ==========================================================================

/** Build a DocumentFragment from plain strings and DOM Nodes (XSS-safe). */
function dialogNodes(...parts: Array<string | Node>): DocumentFragment {
  const frag = document.createDocumentFragment()
  for (const p of parts) {
    frag.appendChild(typeof p === 'string' ? document.createTextNode(p) : p)
  }
  return frag
}

const { showDialog, promptTextDialog } = createDialogController(
  dialogOverlay,
  dialogTitle,
  dialogMessage,
  dialogActions,
)
const showToast = createToastController($('toast'))

// ==========================================================================
// Logging
// ==========================================================================

function log(msg: string) {
  const line = document.createElement('div')
  line.className = 'log-line'
  if (msg.includes('failed') || msg.includes('Error')) line.classList.add('error')
  else if (msg.includes('complete') || msg.includes('opened') || msg.includes('Downloaded')) line.classList.add('success')
  else line.classList.add('info')
  line.textContent = msg
  logEl.appendChild(line)
  logEl.scrollTop = logEl.scrollHeight
  console.log(msg)
}

// ==========================================================================
// UI State
// ==========================================================================

let qualifyModal: ReturnType<typeof initQualifyModal> | null = null

function updateOfflineControlsHint() {
  const connected = camera?.connected ?? false
  offlineControlsHint.hidden = connected || Boolean(activeId) || Boolean(tryingRecipeName)
}

function updateUI() {
  const connected = camera?.connected ?? false
  const rafReady = camera?.rafLoaded ?? false
  const webUsbOk = USBTransport.isSupported()
  const hasDirPicker = typeof window.showDirectoryPicker === 'function'

  statusEl.className = `camera-status-dot ${connected ? 'on' : 'off'}`
  statusEl.title = connected ? 'Connected' : 'Disconnected'
  cameraNameEl.textContent = connected ? camera!.modelName : 'No camera'
  cameraNameEl.classList.toggle('offline', !connected)
  if (!connected) cameraBatteryEl.hidden = true

  btnConnect.hidden = connected
  btnConnect.disabled = connected || !webUsbOk
  btnDisconnect.hidden = !connected
  btnDisconnect.disabled = !connected
  btnScanProps.disabled = !connected
  btnQualifyUsb.disabled = !webUsbOk
  btnNativeBackup.disabled = !connected
  btnNativeRestore.disabled = !connected
  settingsBackupCamNote.hidden = connected
  settingsDiagCamNote.hidden = connected

  const hasAnyRecipe = store.slotCount > 0 || getUnslottedIds(store).some(id => store.presets.get(id)?.origin === 'local')
  btnSnapshotBackup.disabled = !hasAnyRecipe

  btnSelectRaf.disabled = !connected
  btnOpenFolder.hidden = !hasDirPicker
  btnOpenFolder.disabled = !connected

  // Guided empty states
  emptyDisconnectedEl.hidden = connected
  emptyConnectedEl.hidden = !connected
  btnEmptyConnect.disabled = !webUsbOk
  btnEmptyFolder.hidden = !hasDirPicker

  // Contextual exposure for RAF-only controls
  sidebarBottomBar.hidden = !rafReady
  autoRenderRow.hidden = !rafReady
  btnRender.hidden = !rafReady || autoRenderCheckbox.checked
  btnFullRender.hidden = !rafReady
  btnRecipeCard.hidden = !rafReady
  outputSummaryPill.hidden = !rafReady
  lensModOptGroup.hidden = !rafReady

  updateOfflineControlsHint()
  qualifyModal?.refreshConnectionState()
}

btnEmptyConnect.addEventListener('click', () => btnConnect.click())
btnEmptyLibrary.addEventListener('click', () => recipeLibrary.open())
btnEmptyRaf.addEventListener('click', () => btnSelectRaf.click())
btnEmptyFolder.addEventListener('click', () => btnOpenFolder.click())

let lastResultBlob: Blob | null = null
let originalPreviewMode: string | null = null
let originalRefreshPromise: Promise<void> | null = null
let holdComparing = false
let splitMode = false
let splitPct = 50
let pinnedABlobUrl: string | null = null
let pinnedALabel = ''

function clearPinnedA() {
  if (pinnedABlobUrl) {
    URL.revokeObjectURL(pinnedABlobUrl)
    pinnedABlobUrl = null
  }
  pinnedALabel = ''
  btnPinA.classList.remove('active')
  btnPinA.textContent = 'Pin for A/B'
  compareOriginal.textContent = 'Original'
  compareConverted.textContent = 'Edited'
}

function getCompareLeftUrl(): string | null {
  return pinnedABlobUrl ?? originalBlobUrl
}

function updateSplitOverlay() {
  const active = splitMode && Boolean(resultBlobUrl)
  compareClip.hidden = !active
  splitDivider.hidden = !active
  splitLabelLeft.hidden = !active
  splitLabelRight.hidden = !active
  if (!active) return

  const leftUrl = getCompareLeftUrl()
  if (leftUrl && compareOverlayImg.src !== leftUrl) {
    compareOverlayImg.src = leftUrl
  }
  if (!pinnedABlobUrl) {
    ensureOriginalMatchesPreviewMode()
  }
  compareClip.style.clipPath = `inset(0 ${100 - splitPct}% 0 0)`
  splitDivider.style.left = `${splitPct}%`
  splitLabelLeft.textContent = pinnedABlobUrl ? `A: ${pinnedALabel}` : 'Original'
  const rawBase = rafFileName ? rafFileName.replace(/\.raf$/i, '') : 'Edited'
  splitLabelRight.textContent = pinnedABlobUrl ? `B: ${rawBase}` : 'Edited'
}

const previewCache = new PreviewCache(25)
let lastParsedExif: ExifSummary | null = null
let rafCachePrefix = ''

function displayResultUrl(url: string, _byteLength: number, blob?: Blob) {
  if (resultBlobUrl && resultBlobUrl !== url && !previewCache.hasUrl(resultBlobUrl)) {
    URL.revokeObjectURL(resultBlobUrl)
  }
  resultBlobUrl = url
  if (blob) lastResultBlob = blob

  resultImg.src = resultBlobUrl
  canvasEmpty.hidden = true
  resultPanel.classList.add('visible')

  // Preserve split mode when comparing; otherwise reset toggle to converted view
  showingOriginal = false
  holdComparing = false
  originalBadge.classList.remove('visible')
  compareOriginal.classList.remove('active')
  compareConverted.classList.toggle('active', !splitMode)
  compareSplit.classList.toggle('active', splitMode)
  updateSplitOverlay()
}

function showResult(jpeg: Uint8Array): string {
  const blob = new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })
  const url = URL.createObjectURL(blob)
  displayResultUrl(url, jpeg.length, blob)
  return url
}

/** Returns true if any modal overlay is currently visible. */
function anyModalOpen(): boolean {
  return (
    dialogOverlay.classList.contains('visible') ||
    settingsOverlay.classList.contains('visible') ||
    shortcutsOverlay.classList.contains('visible') ||
    recipeCardOverlay.classList.contains('visible') ||
    recipeOverlay.classList.contains('visible') ||
    batchOverlay.classList.contains('visible') ||
    pasteOverlay.classList.contains('visible')
  )
}

/** Lazily re-render unpatched baseProfile when previewMode changed since Original was captured. */
function ensureOriginalMatchesPreviewMode() {
  if (!camera?.rafLoaded) return
  const targetMode = previewModeSelect.value
  if (originalPreviewMode === targetMode || originalRefreshPromise) return

  const seq = rafLoadSeq
  const overrides = getPreviewProfileOverrides()
  // Use cancellable: false so refreshing Original never cancels a queued user preview
  const opts: ConvertOptions = { ...getPreviewConvertOptions(), cancellable: false }
  const token = beginRenderStatus('Updating Original\u2026')

  originalRefreshPromise = camera.reconvert(
    (base) => patchProfile(base, overrides),
    opts,
  ).then((jpeg) => {
    if (seq !== rafLoadSeq) return
    if (originalBlobUrl) URL.revokeObjectURL(originalBlobUrl)
    originalBlobUrl = URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
    originalPreviewMode = targetMode
    if (showingOriginal || holdComparing) {
      resultImg.src = originalBlobUrl
    }
    if (splitMode && !pinnedABlobUrl) updateSplitOverlay()
  }).catch((err) => {
    if (!(err instanceof CancelledError)) {
      log(`Original refresh error: ${err}`)
    }
  }).finally(() => {
    originalRefreshPromise = null
    endRenderStatus(token)
  })
}

function setHoldCompare(active: boolean) {
  if (active === holdComparing) return
  if (active && !originalBlobUrl) return
  holdComparing = active
  if (active) {
    ensureOriginalMatchesPreviewMode()
    if (splitMode) {
      compareClip.hidden = true
      splitDivider.hidden = true
      splitLabelLeft.hidden = true
      splitLabelRight.hidden = true
    }
    originalBadge.textContent = 'ORIGINAL'
    originalBadge.classList.add('visible')
    if (originalBlobUrl) resultImg.src = originalBlobUrl
  } else if (splitMode) {
    originalBadge.classList.remove('visible')
    if (resultBlobUrl) resultImg.src = resultBlobUrl
    updateSplitOverlay()
  } else {
    setCompareView(showingOriginal)
  }
}

function setCompareView(original: boolean) {
  splitMode = false
  showingOriginal = original
  compareOriginal.classList.toggle('active', original)
  compareConverted.classList.toggle('active', !original)
  compareSplit.classList.remove('active')
  updateSplitOverlay()
  originalBadge.classList.toggle('visible', original || holdComparing)
  originalBadge.textContent = pinnedABlobUrl ? `A: ${pinnedALabel}` : 'ORIGINAL'

  if (original) {
    if (!pinnedABlobUrl) ensureOriginalMatchesPreviewMode()
    const refUrl = getCompareLeftUrl()
    if (refUrl) {
      resultImg.src = refUrl
    }
  } else {
    if (resultBlobUrl) resultImg.src = resultBlobUrl
  }
}

function setSplitCompare(enabled: boolean) {
  if (!enabled) {
    setCompareView(false)
    return
  }
  splitMode = true
  showingOriginal = false
  holdComparing = false
  originalBadge.classList.remove('visible')
  if (resultBlobUrl) resultImg.src = resultBlobUrl
  compareOriginal.classList.remove('active')
  compareConverted.classList.remove('active')
  compareSplit.classList.add('active')
  updateSplitOverlay()
}

compareSplit.addEventListener('click', (e) => {
  e.stopPropagation()
  setSplitCompare(!splitMode)
})

btnPinA.addEventListener('click', () => {
  if (pinnedABlobUrl) {
    clearPinnedA()
    updateSplitOverlay()
    return
  }
  if (!lastResultBlob) return
  pinnedABlobUrl = URL.createObjectURL(lastResultBlob)
  const rawBase = rafFileName ? rafFileName.replace(/\.raf$/i, '') : ''
  pinnedALabel = getDefaultRecipeCardName() || rawBase || 'Recipe A'
  btnPinA.classList.add('active')
  btnPinA.textContent = 'Unpin A'
  compareOriginal.textContent = 'Pinned A'
  compareConverted.textContent = 'Current'
  setSplitCompare(true)
  log(`Pinned "${pinnedALabel}" as A for comparison`)
})

// Draggable vertical wipe divider
let draggingSplit = false
splitDivider.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  draggingSplit = true
  splitDivider.setPointerCapture(e.pointerId)
})
splitDivider.addEventListener('pointermove', (e) => {
  if (!draggingSplit) return
  const rect = previewStage.getBoundingClientRect()
  if (rect.width <= 0) return
  splitPct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100))
  updateSplitOverlay()
})
const endSplitDrag = (e: PointerEvent) => {
  if (!draggingSplit) return
  draggingSplit = false
  if (splitDivider.hasPointerCapture(e.pointerId)) {
    splitDivider.releasePointerCapture(e.pointerId)
  }
}
splitDivider.addEventListener('pointerup', endSplitDrag)
splitDivider.addEventListener('pointercancel', endSplitDrag)

// ==========================================================================
// Preview zoom / pan & live RGB/luma histogram
// ==========================================================================

let zoomLevel = 1
let panX = 0
let panY = 0
let isPanning = false
let panStartX = 0
let panStartY = 0
let panOriginX = 0
let panOriginY = 0

function clampPan() {
  if (zoomLevel <= 1) { panX = 0; panY = 0; return }
  const maxX = (resultImg.clientWidth * (zoomLevel - 1)) / 2
  const maxY = (resultImg.clientHeight * (zoomLevel - 1)) / 2
  panX = Math.max(-maxX, Math.min(maxX, panX))
  panY = Math.max(-maxY, Math.min(maxY, panY))
}

function applyZoomTransform() {
  clampPan()
  const tf = zoomLevel <= 1
    ? ''
    : `translate(${panX}px, ${panY}px) scale(${zoomLevel})`
  resultImg.style.transform = tf
  compareOverlayImg.style.transform = tf
  zebraCanvas.style.transform = tf
  previewStage.classList.toggle('zoomed', zoomLevel > 1)
  zoomPill.classList.toggle('zoomed', zoomLevel > 1)
  zoomPill.textContent = zoomLevel <= 1 ? 'Fit' : `${Math.round(zoomLevel * 100)}%`
}

function resetZoom() {
  zoomLevel = 1
  panX = 0
  panY = 0
  isPanning = false
  previewStage.classList.remove('panning')
  applyZoomTransform()
}

function toggleFit100() {
  if (zoomLevel > 1.01) {
    resetZoom()
    return
  }
  const natW = resultImg.naturalWidth
  const dispW = resultImg.clientWidth
  zoomLevel = natW > 0 && dispW > 0 && natW > dispW ? Math.min(8, natW / dispW) : 2
  panX = 0
  panY = 0
  applyZoomTransform()
}

previewStage.addEventListener('wheel', (e) => {
  if (!resultBlobUrl) return
  e.preventDefault()
  const rect = previewStage.getBoundingClientRect()
  const cx = e.clientX - (rect.left + rect.width / 2)
  const cy = e.clientY - (rect.top + rect.height / 2)
  const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
  const nextZoom = Math.max(1, Math.min(8, zoomLevel * factor))
  if (nextZoom <= 1.01) {
    resetZoom()
    return
  }
  const ratio = nextZoom / zoomLevel
  panX = cx - (cx - panX) * ratio
  panY = cy - (cy - panY) * ratio
  zoomLevel = nextZoom
  applyZoomTransform()
}, { passive: false })

let splitTapTimer: ReturnType<typeof setTimeout> | null = null
let splitTapStartX = 0
let splitTapStartY = 0
let splitTapPending = false
let touchHoldTimer: ReturnType<typeof setTimeout> | null = null
let touchHoldStartX = 0
let touchHoldStartY = 0

function cancelTouchHold() {
  if (touchHoldTimer) { clearTimeout(touchHoldTimer); touchHoldTimer = null }
}

previewStage.addEventListener('dblclick', () => {
  cancelTouchHold()
  if (splitTapTimer) { clearTimeout(splitTapTimer); splitTapTimer = null }
  splitTapPending = false
  if (resultBlobUrl) toggleFit100()
})
zoomPill.addEventListener('click', () => {
  if (resultBlobUrl) toggleFit100()
})

// Press-and-hold on preview image (when Fit) or drag-to-pan (when zoomed)
// In Split mode, a single click/tap moves the split divider to that X position (double-tap still zooms).
resultImg.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !originalBlobUrl) return
  if (zoomLevel > 1.01) {
    isPanning = true
    panStartX = e.clientX
    panStartY = e.clientY
    panOriginX = panX
    panOriginY = panY
    previewStage.classList.add('panning')
    resultImg.setPointerCapture(e.pointerId)
  } else if (splitMode) {
    splitTapPending = true
    splitTapStartX = e.clientX
    splitTapStartY = e.clientY
  } else if (e.pointerType === 'touch') {
    cancelTouchHold()
    touchHoldStartX = e.clientX
    touchHoldStartY = e.clientY
    touchHoldTimer = setTimeout(() => {
      touchHoldTimer = null
      setHoldCompare(true)
    }, 160)
  } else {
    setHoldCompare(true)
  }
})

// Horizontal swipe left/right on preview stage in Folder Mode when zoom === 1x
let swipeStartX = 0
let swipeStartY = 0
let swipeActive = false

previewStage.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1 || zoomLevel > 1.01 || draggingSplit || folderEntries.length === 0) {
    swipeActive = false
    return
  }
  swipeActive = true
  swipeStartX = e.touches[0].clientX
  swipeStartY = e.touches[0].clientY
}, { passive: true })

previewStage.addEventListener('touchend', (e) => {
  if (!swipeActive || e.changedTouches.length !== 1) return
  swipeActive = false
  if (zoomLevel > 1.01 || draggingSplit || folderEntries.length === 0) return
  const dx = e.changedTouches[0].clientX - swipeStartX
  const dy = e.changedTouches[0].clientY - swipeStartY
  if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.5) return
  stepFolderBy(dx < 0 ? 1 : -1)
}, { passive: true })
resultImg.addEventListener('pointermove', (e) => {
  if (touchHoldTimer && (Math.abs(e.clientX - touchHoldStartX) > 10 || Math.abs(e.clientY - touchHoldStartY) > 10)) {
    cancelTouchHold()
  }
  if (!isPanning) return
  panX = panOriginX + (e.clientX - panStartX)
  panY = panOriginY + (e.clientY - panStartY)
  applyZoomTransform()
})
for (const ev of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
  resultImg.addEventListener(ev, (e) => {
    cancelTouchHold()
    if (isPanning && ev !== 'pointerleave') {
      isPanning = false
      previewStage.classList.remove('panning')
    }
    if (holdComparing) setHoldCompare(false)
    if (ev === 'pointerup' && splitTapPending && splitMode && !draggingSplit) {
      splitTapPending = false
      const dx = Math.abs(e.clientX - splitTapStartX)
      const dy = Math.abs(e.clientY - splitTapStartY)
      if (dx < 10 && dy < 10) {
        if (splitTapTimer) {
          // Second tap within 240ms: cancel single-tap split move (let double-tap zoom handle it)
          clearTimeout(splitTapTimer)
          splitTapTimer = null
        } else {
          const clientX = e.clientX
          splitTapTimer = setTimeout(() => {
            splitTapTimer = null
            if (!splitMode) return
            const rect = previewStage.getBoundingClientRect()
            if (rect.width <= 0) return
            splitPct = Math.max(2, Math.min(98, ((clientX - rect.left) / rect.width) * 100))
            updateSplitOverlay()
          }, 240)
        }
      }
    } else if (ev !== 'pointerup') {
      splitTapPending = false
    }
  })
}

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || anyModalOpen() || isEditableTarget(e.target, true)) return
  if (e.metaKey || e.ctrlKey || e.altKey) return
  const k = e.key.toLowerCase()
  const inFolder = folderEntries.length > 0 && folderHandle !== null
  if (e.key === '\\' && !e.repeat && originalBlobUrl) {
    setHoldCompare(true)
  } else if ((k === 'f' || (e.key === '0' && !inFolder)) && resultBlobUrl) {
    resetZoom()
  } else if ((k === 'z' || (e.key === '1' && !inFolder)) && resultBlobUrl) {
    toggleFit100()
  } else if (inFolder) {
    if (k === 'p') {
      e.preventDefault()
      setCurrentCull({ flag: 'pick' })
    } else if (k === 'x') {
      e.preventDefault()
      setCurrentCull({ flag: 'reject' })
    } else if (k === 'u') {
      e.preventDefault()
      setCurrentCull({ flag: null, rating: 0 })
    } else if (e.key >= '0' && e.key <= '5') {
      e.preventDefault()
      setCurrentCull({ rating: parseInt(e.key, 10) })
    }
  }
})
document.addEventListener('keyup', (e) => {
  if (e.key === '\\' && holdComparing) setHoldCompare(false)
})

// Live RGB + Luma histogram & Highlight/Shadow Clipping Zebra overlay (J key)
let zebraEnabled = false

function drawHistogram() {
  renderHistogram(resultImg, histogramCanvas, histogramSection)
}

function drawZebraOverlay() {
  renderZebraOverlay(resultImg, zebraCanvas, zebraEnabled, zebraHiColorInput.value, zebraLoColorInput.value)
}

function toggleZebra() {
  zebraEnabled = !zebraEnabled
  btnZebra.classList.toggle('active', zebraEnabled)
  savePrefs()
  drawZebraOverlay()
}

btnZebra.addEventListener('click', toggleZebra)

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
  if (anyModalOpen() || isEditableTarget(e.target, true)) return
  if (e.key.toLowerCase() === 'j' && resultBlobUrl) {
    e.preventDefault()
    toggleZebra()
  }
})

resultImg.addEventListener('load', () => {
  drawHistogram()
  drawZebraOverlay()
})

// ==========================================================================
// Thumbnails & Recent files
// ==========================================================================

/** Generate a small thumbnail as a data URL from a JPEG Uint8Array. */
function generateThumbnail(jpeg: Uint8Array): Promise<string> {
  return new Promise((resolve) => {
    const blob = new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      const scale = 64 / Math.max(img.width, img.height)
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
      resolve(canvas.toDataURL('image/jpeg', 0.7))
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      resolve('')
    }
    img.src = url
  })
}

// --- IndexedDB helpers for FileSystemFileHandle persistence ---

let dbPromise: Promise<IDBDatabase | null> | null = null

function getDB(): Promise<IDBDatabase | null> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1)
        req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }
  return dbPromise
}

async function saveHandleToIDB(name: string, handle: FileSystemFileHandle): Promise<void> {
  const db = await getDB()
  if (!db) return
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).put(handle, name)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

async function getHandleFromIDB(name: string): Promise<FileSystemFileHandle | null> {
  const db = await getDB()
  if (!db) return null
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly')
    const req = tx.objectStore(IDB_STORE).get(name)
    req.onsuccess = () => resolve(req.result ?? null)
    req.onerror = () => reject(req.error)
  })
}

async function removeHandleFromIDB(name: string): Promise<void> {
  const db = await getDB()
  if (!db) return
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    tx.objectStore(IDB_STORE).delete(name)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

async function clearAllRecent(): Promise<void> {
  recentFiles = []
  try { localStorage.removeItem(RECENT_KEY) } catch { /* ignore */ }
  const db = await getDB().catch(() => null)
  if (db) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    })
  }
  renderRecentFiles()
}

// --- Recent files persistence (thumbnails in localStorage, handles in IndexedDB) ---

/** Load recent files from localStorage + IndexedDB. */
async function loadRecentFromStorage(): Promise<RecentFile[]> {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const items = parsed.filter(
      (i): i is { name: string; thumb: string } =>
        Boolean(i && typeof i === 'object' && typeof (i as Record<string, unknown>).name === 'string'),
    ).map(i => ({
      name: i.name,
      thumb: typeof i.thumb === 'string' && i.thumb.startsWith('data:image/') ? i.thumb : '',
    }))
    const handles = await Promise.all(
      items.map(i => getHandleFromIDB(i.name).catch(() => null))
    )
    return items.map((i, idx) => ({
      name: i.name, handle: handles[idx], data: null, thumbDataUrl: i.thumb,
    }))
  } catch { return [] }
}

/** Save recent file metadata to localStorage + handle to IndexedDB. */
function saveRecentToStorage() {
  try {
    const items = recentFiles.map(f => ({ name: f.name, thumb: f.thumbDataUrl }))
    localStorage.setItem(RECENT_KEY, JSON.stringify(items))
  } catch {
    // Ignore quota / storage-disabled errors
  }
}

/** Add or update an entry in the recent files list (avoid pinning 50-85MB buffers when handle exists). */
async function addToRecent(name: string, handle: FileSystemFileHandle, thumbDataUrl: string) {
  recentFiles = recentFiles.filter(f => f.name !== name)
  recentFiles.unshift({ name, handle, data: null, thumbDataUrl })
  while (recentFiles.length > MAX_RECENT) {
    const removed = recentFiles.pop()!
    removeHandleFromIDB(removed.name).catch(() => {})
  }
  saveRecentToStorage()
  await saveHandleToIDB(name, handle).catch(() => {})
  renderRecentFiles()
}

/** Render the recent files list. */
function renderRecentFiles() {
  recentFilesEl.replaceChildren()
  recentDetailsEl.hidden = recentFiles.length === 0
  for (const f of recentFiles) {
    const item = document.createElement('div')
    item.className = 'recent-file'
    if (f.name === rafFileName) item.classList.add('active')

    if (f.thumbDataUrl) {
      const thumb = document.createElement('img')
      thumb.className = 'recent-thumb'
      thumb.src = f.thumbDataUrl
      thumb.alt = ''
      item.appendChild(thumb)
    }

    const name = document.createElement('span')
    name.className = 'recent-name'
    name.textContent = f.name
    item.appendChild(name)

    const del = document.createElement('button')
    del.className = 'recent-delete'
    del.textContent = '\u00d7'
    del.setAttribute('aria-label', 'Remove from recent files')
    del.title = 'Remove from recent files'
    del.addEventListener('click', (e) => { e.stopPropagation(); removeRecentEntry(f.name); renderRecentFiles() })
    item.appendChild(del)

    item.addEventListener('click', () => loadRecentFile(f))
    recentFilesEl.appendChild(item)
  }
}

/** Load a file from the recent list using its stored FileSystemFileHandle. */
async function loadRecentFile(f: RecentFile) {
  if (!camera) return
  if (f.name === rafFileName && f.data) return // already loaded

  // If we have cached data, use it directly
  if (f.data) {
    rafData = f.data
    rafFileName = f.name
    currentFileHandle = f.handle
    await doLoadRaf()
    return
  }

  // Try to read from the stored handle
  if (!f.handle) {
    await showDialog('File Unavailable', `"${f.name}" can no longer be reopened automatically. Removing it from Recent Files.`, [{ label: 'OK', primary: true }])
    removeRecentEntry(f.name)
    return
  }

  try {
    // Request permission if needed (browser may prompt)
    const perm = await f.handle.queryPermission({ mode: 'read' })
    if (perm !== 'granted') {
      const req = await f.handle.requestPermission({ mode: 'read' })
      if (req !== 'granted') return
    }

    const file = await f.handle.getFile()
    const data = await file.arrayBuffer()
    if (!isValidRafBuffer(data)) {
      log(`Skipped ${f.name}: invalid RAF header`)
      return
    }
    // Keep open folder filmstrip intact; highlight if file is in current folder
    if (folderHandle && folderEntries.length > 0) {
      saveCurrentPhotoEdits()
      const idx = folderEntries.findIndex(entry => entry.name === f.name)
      folderIndex = idx // -1 clears active highlight while keeping filmstrip visible
      updateFolderNavUI()
    }
    rafData = data
    rafFileName = f.name
    currentFileHandle = f.handle
    await doLoadRaf()
    if (folderHandle && folderEntries.length > 0) {
      updateFolderNavUI()
    }
  } catch {
    await showDialog('File Not Found', `"${f.name}" could not be opened. It may have been moved or deleted.`, [{ label: 'OK', primary: true }])
    removeRecentEntry(f.name)
  }
}

/** Remove a recent file entry by name. */
function removeRecentEntry(name: string) {
  recentFiles = recentFiles.filter(f => f.name !== name)
  saveRecentToStorage()
  removeHandleFromIDB(name).catch(() => {})
  renderRecentFiles()
}

let rafLoadSeq = 0

/** Core RAF load flow — upload, get preview, detect preset, generate thumbnail. */
async function doLoadRaf(cancellable = false) {
  if (!camera || !rafData) return
  const seq = ++rafLoadSeq
  const data = rafData // capture after null guard — rafData is module-level mutable
  const fileName = rafFileName
  const fileHandle = currentFileHandle

  showLoading(`Loading ${fileName}\u2026`)

  try {
    const previewMode = previewModeSelect.value
    const previewOpts: ConvertOptions = { ...getPreviewConvertOptions(), cancellable }
    const previewOverrides = getPreviewProfileOverrides()
    const jpeg = await camera.loadRaf(
      data,
      previewOpts,
      (base) => patchProfile(base, previewOverrides),
    )
    if (seq !== rafLoadSeq) return // superseded by newer RAF load

    // Cache the original rendering (base profile, no edits) for before/after
    resetZoom()
    rafCachePrefix = `${fileName}:${data.byteLength}`
    if (originalBlobUrl) URL.revokeObjectURL(originalBlobUrl)
    originalBlobUrl = URL.createObjectURL(new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }))
    originalPreviewMode = previewMode
    originalRefreshPromise = null
    lastParsedExif = parseJpegExif(jpeg)
    exifStrip.textContent = formatExifSummary(lastParsedExif)

    const initialUrl = showResult(jpeg)
    activePhotoName = fileName

    const thumbUrl = await generateThumbnail(jpeg)
    if (seq !== rafLoadSeq) return
    if (fileHandle) {
      await addToRecent(fileName, fileHandle, thumbUrl)
    }

    if (camera.baseProfile) {
      updateProcessorRanges(isXProcessor5(camera.baseProfile))
      capturedMaxDR = getCapturedMaxDR(camera.baseProfile)
      exifStrip.textContent = formatExifSummary(lastParsedExif, { maxDR: capturedMaxDR })
      const baseLmo = readD185Param(camera.baseProfile, D185Idx.LensModulationOpt)
      lensModOptSelect.value = baseLmo === 2 ? '2' : '1'
      const values = cameraProfileToUIValues(camera.baseProfile)
      asShotValues = { ...values }
      const name = fileName.replace(/\.RAF$/i, '')
      const { id, matched } = setRafPreset(store, name, values, workingCopies)
      selectPreset(id, false) // don't re-render — patching preserves EXIF sentinels
      updateDRConstraints()
      updateModifiedIndicators()
      // Only cache the unpatched base render under its own As-Shot settings key
      // (a fuzzy-matched preset may differ on sentinel fields like exposure/DRP)
      if (!matched) {
        const initialSettings = getSettings()
        previewCache.set(
          `${rafCachePrefix}|${previewMode}|${JSON.stringify(initialSettings)}`,
          { url: initialUrl, byteLength: jpeg.length, blob: lastResultBlob ?? undefined },
          resultBlobUrl,
        )
        lastRenderedSettings = initialSettings
      } else {
        lastRenderedSettings = null
        updateNeedsRender()
      }
      resetHistory(getCurrentUIValues())
      if (matched) {
        log(`RAF settings match preset "${displayName(id)}"`)
      } else {
        log('RAF preset created — drag to Local to save')
      }
    }
  } catch (err) {
    if (err instanceof CancelledError) return
    log(`Error: ${err}`)
  } finally {
    hideLoading()
    updateUI()
  }
}

// ==========================================================================
// Populate dropdowns
// ==========================================================================

function populateSelect(select: HTMLSelectElement, labels: Record<number, string>) {
  for (const [value, label] of Object.entries(labels)) {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    select.appendChild(opt)
  }
}

populateSelect(filmSimSelect, FilmSimLabels)
populateSelect(wbModeSelect, WBModeLabels)
populateSelect(dynRangeSelect, DynRangeLabels)
populateSelect(dRangePriSelect, DRangePriorityLabels)
updateDRConstraints()
populateSelect(grainStrengthSelect, GrainStrengthLabels)
populateSelect(grainSizeSelect, GrainSizeLabels)
populateSelect(colorChromeSelect, ColorChromeLabels)
populateSelect(ccFxBlueSelect, ColorChromeFxBlueLabels)
populateSelect(smoothSkinSelect, SmoothSkinLabels)

populateSelect(outputFormatSelect, FileTypeLabels)
populateSelect(outputSizeSelect, ImageSizeLabels)
populateSelect(outputQualitySelect, ImageQualityLabels)
populateSelect(outputColorSpaceSelect, ColorSpaceLabels)

// Default output settings (L 3:2 Fine JPEG sRGB) + unified versioned localStorage persistence
const PREFS_KEY = 'filmkit:prefs'
const LEGACY_OUTPUT_PREFS_KEY = 'filmkit_output_prefs'

function updateOutputQualityVisibility() {
  const fmt = parseInt(outputFormatSelect.value)
  const isTiff = fmt === FileType.TIFF8 || fmt === FileType.TIFF16
  outputQualityGroup.hidden = isTiff
  outputSizeSelect.disabled = isTiff
  outputSizeHint.hidden = !isTiff
  outputSizeSelect.title = isTiff ? 'TIFF exports always use full sensor resolution.' : ''
}

function updateOutputSummaryPill() {
  const fmt = parseInt(outputFormatSelect.value) || FileType.JPEG
  const size = parseInt(outputSizeSelect.value) || ImageSize.L_3x2
  const qual = parseInt(outputQualitySelect.value) || ImageQuality.Fine
  const isTiff = fmt === FileType.TIFF8 || fmt === FileType.TIFF16
  const fmtLabel = FileTypeLabels[fmt] ?? 'JPEG'
  const sizeLabel = ImageSizeLabels[size] ?? 'L 3:2'
  const parts = isTiff
    ? [fmtLabel, 'Full res']
    : [fmtLabel, sizeLabel, ImageQualityLabels[qual] ?? 'Fine']
  outputSummaryPill.textContent = `${parts.join(' · ')} \u25be`
}

function setSelectIfValid(select: HTMLSelectElement, val: unknown) {
  if (val === undefined || val === null) return
  const s = String(val)
  if (Array.from(select.options).some(o => o.value === s)) {
    select.value = s
  }
}

const LEFT_SIDEBAR_DEFAULT = 280
const LEFT_SIDEBAR_MIN = 210
const LEFT_SIDEBAR_MAX = 380
const LEFT_COLLAPSE_THRESHOLD = 150

const RIGHT_SIDEBAR_DEFAULT = 320
const RIGHT_SIDEBAR_MIN = 270
const RIGHT_SIDEBAR_MAX = 440
const RIGHT_COLLAPSE_THRESHOLD = 180

let leftSidebarCollapsed = false
let rightSidebarCollapsed = false
let leftSidebarWidth = LEFT_SIDEBAR_DEFAULT
let rightSidebarWidth = RIGHT_SIDEBAR_DEFAULT

function clampSidebarWidth(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  return Math.max(min, Math.min(max, Math.round(val)))
}

function applySidebarLayout(persist = true) {
  appEl.style.setProperty('--sidebar-left-w', `${leftSidebarWidth}px`)
  appEl.style.setProperty('--sidebar-right-w', `${rightSidebarWidth}px`)
  appEl.classList.toggle('left-collapsed', leftSidebarCollapsed)
  appEl.classList.toggle('right-collapsed', rightSidebarCollapsed)

  btnToggleLeft.setAttribute('aria-expanded', String(!leftSidebarCollapsed))
  btnToggleLeft.setAttribute('aria-label', leftSidebarCollapsed ? 'Expand left sidebar' : 'Collapse left sidebar')
  btnToggleLeft.title = leftSidebarCollapsed ? 'Expand left sidebar ([)' : 'Collapse left sidebar ([)'
  btnToggleLeft.textContent = leftSidebarCollapsed ? '\u25b8' : '\u25c2'

  btnToggleRight.setAttribute('aria-expanded', String(!rightSidebarCollapsed))
  btnToggleRight.setAttribute('aria-label', rightSidebarCollapsed ? 'Expand right sidebar' : 'Collapse right sidebar')
  btnToggleRight.title = rightSidebarCollapsed ? 'Expand right sidebar (])' : 'Collapse right sidebar (])'
  btnToggleRight.textContent = rightSidebarCollapsed ? '\u25c2' : '\u25b8'

  if (persist) savePrefs()
}

function wireSidebarEdgeRail(
  side: 'left' | 'right',
  rail: HTMLElement,
  toggleBtn: HTMLButtonElement,
) {
  const minW = side === 'left' ? LEFT_SIDEBAR_MIN : RIGHT_SIDEBAR_MIN
  const maxW = side === 'left' ? LEFT_SIDEBAR_MAX : RIGHT_SIDEBAR_MAX
  const defaultW = side === 'left' ? LEFT_SIDEBAR_DEFAULT : RIGHT_SIDEBAR_DEFAULT
  const collapseAt = side === 'left' ? LEFT_COLLAPSE_THRESHOLD : RIGHT_COLLAPSE_THRESHOLD

  let dragging = false
  let didDrag = false
  let startX = 0

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return
    if (!didDrag) {
      if (Math.abs(e.clientX - startX) < 4) return
      didDrag = true
      rail.classList.add('dragging')
      appEl.classList.add('resizing-sidebar')
    }
    const rawW = side === 'left' ? e.clientX : window.innerWidth - e.clientX
    if (rawW < collapseAt) {
      if (side === 'left') leftSidebarCollapsed = true
      else rightSidebarCollapsed = true
    } else {
      const clamped = Math.max(minW, Math.min(maxW, Math.round(rawW)))
      if (side === 'left') {
        leftSidebarCollapsed = false
        leftSidebarWidth = clamped
      } else {
        rightSidebarCollapsed = false
        rightSidebarWidth = clamped
      }
    }
    applySidebarLayout(false)
  }

  const endDrag = () => {
    if (!dragging) return
    dragging = false
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', endDrag)
    window.removeEventListener('pointercancel', endDrag)
    rail.classList.remove('dragging')
    appEl.classList.remove('resizing-sidebar')
    if (didDrag) {
      savePrefs()
      // Clear didDrag after any synchronous post-pointerup click event
      setTimeout(() => { didDrag = false }, 0)
    }
  }

  rail.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || mobileQuery.matches) return
    startX = e.clientX
    didDrag = false
    dragging = true
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', endDrag)
    window.addEventListener('pointercancel', endDrag)
  })

  rail.addEventListener('dblclick', (e) => {
    if (mobileQuery.matches || e.target === toggleBtn) return
    if (side === 'left') {
      leftSidebarCollapsed = false
      leftSidebarWidth = defaultW
    } else {
      rightSidebarCollapsed = false
      rightSidebarWidth = defaultW
    }
    applySidebarLayout(true)
  })

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    if (didDrag) {
      didDrag = false
      return
    }
    if (side === 'left') leftSidebarCollapsed = !leftSidebarCollapsed
    else rightSidebarCollapsed = !rightSidebarCollapsed
    applySidebarLayout(true)
  })
}

wireSidebarEdgeRail('left', edgeRailLeft, btnToggleLeft)
wireSidebarEdgeRail('right', edgeRailRight, btnToggleRight)

function loadPrefs() {
  outputFormatSelect.value = String(FileType.JPEG)
  outputSizeSelect.value = String(ImageSize.L_3x2)
  outputQualitySelect.value = String(ImageQuality.Fine)
  outputColorSpaceSelect.value = String(ColorSpace.sRGB)
  zebraHiColorInput.value = DEFAULT_ZEBRA_HI
  zebraLoColorInput.value = DEFAULT_ZEBRA_LO
  zebraEnabled = false
  leftSidebarCollapsed = false
  rightSidebarCollapsed = false
  leftSidebarWidth = LEFT_SIDEBAR_DEFAULT
  rightSidebarWidth = RIGHT_SIDEBAR_DEFAULT
  try {
    const raw = localStorage.getItem(PREFS_KEY) ?? localStorage.getItem(LEGACY_OUTPUT_PREFS_KEY)
    if (raw) {
      const p = JSON.parse(raw)
      setSelectIfValid(previewModeSelect, p.previewMode)
      setSelectIfValid(outputFormatSelect, p.format)
      setSelectIfValid(outputSizeSelect, p.size)
      setSelectIfValid(outputQualitySelect, p.quality)
      setSelectIfValid(outputColorSpaceSelect, p.colorSpace)
      if (typeof p.autoRender === 'boolean') {
        autoRenderCheckbox.checked = p.autoRender
      }
      if (typeof p.zebraEnabled === 'boolean') {
        zebraEnabled = p.zebraEnabled
      }
      if (typeof p.zebraHiColor === 'string' && /^#[0-9a-f]{6}$/i.test(p.zebraHiColor)) {
        zebraHiColorInput.value = p.zebraHiColor
      }
      if (typeof p.zebraLoColor === 'string' && /^#[0-9a-f]{6}$/i.test(p.zebraLoColor)) {
        zebraLoColorInput.value = p.zebraLoColor
      }
      if (typeof p.leftSidebarCollapsed === 'boolean') {
        leftSidebarCollapsed = p.leftSidebarCollapsed
      }
      if (typeof p.rightSidebarCollapsed === 'boolean') {
        rightSidebarCollapsed = p.rightSidebarCollapsed
      }
      leftSidebarWidth = clampSidebarWidth(p.leftSidebarWidth, LEFT_SIDEBAR_MIN, LEFT_SIDEBAR_MAX, LEFT_SIDEBAR_DEFAULT)
      rightSidebarWidth = clampSidebarWidth(p.rightSidebarWidth, RIGHT_SIDEBAR_MIN, RIGHT_SIDEBAR_MAX, RIGHT_SIDEBAR_DEFAULT)
    }
  } catch {
    // Ignore malformed storage
  }
  applySidebarLayout(false)
  btnZebra.classList.toggle('active', zebraEnabled)
  updateOutputQualityVisibility()
  updateOutputSummaryPill()
  drawZebraOverlay()
}

function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      version: 1,
      previewMode: previewModeSelect.value,
      format: outputFormatSelect.value,
      size: outputSizeSelect.value,
      quality: outputQualitySelect.value,
      colorSpace: outputColorSpaceSelect.value,
      autoRender: autoRenderCheckbox.checked,
      zebraEnabled,
      zebraHiColor: zebraHiColorInput.value,
      zebraLoColor: zebraLoColorInput.value,
      leftSidebarCollapsed,
      rightSidebarCollapsed,
      leftSidebarWidth,
      rightSidebarWidth,
    }))
  } catch {
    // Ignore storage errors
  }
}

zebraHiColorInput.addEventListener('input', () => { savePrefs(); drawZebraOverlay() })
zebraLoColorInput.addEventListener('input', () => { savePrefs(); drawZebraOverlay() })

loadPrefs()

// Camera diagnostics & battery state
let cameraBatteryPct: number | null = null
let batteryTimer: ReturnType<typeof setInterval> | null = null
let cameraFirmware = ''
let cameraIopCode = ''
let cameraIsXP5: boolean | null = null
const BATTERY_REFRESH_MS = 5 * 60_000
const historyClearHooks: Array<() => void> = []

function updateBatteryUI() {
  if (cameraBatteryPct === null || !camera?.connected) {
    cameraBatteryEl.hidden = true
    return
  }
  cameraBatteryEl.hidden = false
  cameraBatteryEl.textContent = `${cameraBatteryPct}%`
  cameraBatteryEl.title = `Camera battery: ${cameraBatteryPct}%`
  cameraBatteryEl.classList.toggle('low', cameraBatteryPct <= 20)
}

async function refreshBattery() {
  if (!camera?.connected || batchAbort || loadingOverlay.classList.contains('visible')) return
  try {
    const pct = await camera.getBatteryLevel()
    if (!camera?.connected) return
    cameraBatteryPct = pct
    updateBatteryUI()
  } catch {
    // Non-fatal
  }
}

function startBatteryRefresh() {
  stopBatteryRefresh()
  refreshBattery()
  batteryTimer = setInterval(refreshBattery, BATTERY_REFRESH_MS)
}

function stopBatteryRefresh() {
  if (batteryTimer) {
    clearInterval(batteryTimer)
    batteryTimer = null
  }
}

function getDiagnosticsRows(): Array<[string, string]> {
  const connected = camera?.connected ?? false
  if (!connected || !camera) {
    return [
      ['Status', 'Disconnected'],
      ['App Version', `v${__APP_VERSION__}`],
    ]
  }
  const hasPresets = camera.supportedProperties.has(0xD18C)
  const hasRawConv = camera.supportedProperties.has(0xD185)
  const caps = [
    hasPresets ? 'Recipes' : null,
    hasRawConv ? 'RAW Conversion' : null,
  ].filter(Boolean).join(', ') || 'Basic'
  const proc = cameraIsXP5 === null
    ? (cameraIopCode || 'Unknown')
    : `${cameraIsXP5 ? 'X-Processor 5' : 'X-Processor 4 or earlier'}${cameraIopCode ? ` (${cameraIopCode})` : ''}`
  return [
    ['Model', camera.modelName || 'Unknown'],
    ['Firmware', cameraFirmware || 'Unknown'],
    ['Processor', proc],
    ['Battery', cameraBatteryPct !== null ? `${cameraBatteryPct}%` : 'N/A'],
    ['Capabilities', `${caps} (${camera.supportedProperties.size} properties)`],
    ['App Version', `v${__APP_VERSION__}`],
  ]
}

function renderDiagnostics() {
  diagListEl.replaceChildren()
  for (const [k, v] of getDiagnosticsRows()) {
    diagListEl.append(el('dt', k), el('dd', v))
  }
}

btnCopySupport.addEventListener('click', () => {
  const rows = getDiagnosticsRows().map(([k, v]) => `${k}: ${v}`).join('\n')
  const report = [
    '=== FilmKit Studio Support Report ===',
    rows,
    `User-Agent: ${navigator.userAgent}`,
    '',
    '=== Debug Log ===',
    logEl.textContent ?? '',
  ].join('\n')
  navigator.clipboard.writeText(report).then(() => {
    const prev = btnCopySupport.textContent
    btnCopySupport.textContent = 'Copied!'
    setTimeout(() => { btnCopySupport.textContent = prev }, 1400)
  }).catch(() => {
    log('Failed to copy support report to clipboard')
  })
})

btnClearHistory.addEventListener('click', async () => {
  const choice = await showDialog(
    'Clear History & Cache',
    'Clear recent files, preview cache, filmstrip thumbnails, culling flags, and per-photo edits? Your Local Recipes and Camera Backups will be preserved.',
    [{ label: 'Cancel' }, { label: 'Clear', danger: true }],
  )
  if (choice !== 1) return
  await clearAllRecent()
  previewCache.clear(resultBlobUrl)
  clearFilmstripThumbs()
  try { localStorage.removeItem('filmkit:cull') } catch { /* ignore */ }
  for (const hook of historyClearHooks) hook()
  renderFilmstrip()
  showToast('History and cache cleared')
  log('Cleared history, culling flags, and preview cache')
})

btnResetSettings.addEventListener('click', async () => {
  const choice = await showDialog(
    'Reset Settings',
    'Reset all preview, export output, and overlay settings back to defaults?',
    [{ label: 'Cancel' }, { label: 'Reset', danger: true }],
  )
  if (choice !== 1) return
  try {
    localStorage.removeItem(PREFS_KEY)
    localStorage.removeItem(LEGACY_OUTPUT_PREFS_KEY)
  } catch { /* ignore */ }
  previewModeSelect.value = 'preview'
  autoRenderCheckbox.checked = true
  loadPrefs()
  updateUI()
  showToast('Settings reset to defaults')
  log('Settings reset to defaults')
})

// Settings modal tabs & open/close
type SettingsTab = 'output' | 'backups' | 'advanced'

function setSettingsTab(tab: SettingsTab) {
  settingsTabsEl.querySelectorAll<HTMLButtonElement>('.settings-tab').forEach((btn) => {
    const active = btn.dataset.settingsTab === tab
    btn.classList.toggle('active', active)
    btn.setAttribute('aria-selected', String(active))
  })
  settingsOverlay.querySelectorAll<HTMLElement>('.settings-tab-panel').forEach((panel) => {
    panel.hidden = panel.dataset.settingsPanel !== tab
  })
}

settingsTabsEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.settings-tab')
  const tab = btn?.dataset.settingsTab as SettingsTab | undefined
  if (tab) setSettingsTab(tab)
})

function openSettingsModal(tab?: SettingsTab) {
  if (tab) setSettingsTab(tab)
  renderBackupList()
  renderDiagnostics()
  updateUI()
  settingsOverlay.classList.add('visible')
}

const { renderBackupList, restoreBackup } = initBackupPanel({
  backupListEl,
  btnSnapshotBackup,
  btnExportBackup,
  btnImportBackup,
  btnNativeBackup,
  btnNativeRestore,
  getCamera: () => camera,
  getStore: () => store,
  getWorkingCopies: () => workingCopies,
  getActiveId: () => activeId,
  getCameraModel: () => camera?.modelName,
  closeSettingsModal,
  applyToUI: (name, values) => applyToUI(name, values),
  flushSaveLocal,
  renderPresetList,
  updatePresetBar,
  showDialog,
  showToast,
  log,
})

function closeSettingsModal() {
  settingsOverlay.classList.remove('visible')
}
btnSettings.addEventListener('click', () => openSettingsModal())
outputSummaryPill.addEventListener('click', () => openSettingsModal('output'))

function getDefaultRecipeCardName(): string {
  if (!activeId) return tryingRecipeName ?? ''
  const activePreset = store.presets.get(activeId)
  // Do not default Recipe Name to the auto-created RAF filename
  if (activePreset && activePreset.origin === 'raf') return ''
  const raw = presetBarName.value.trim()
  if (!raw || (rafFileName && raw === rafFileName)) return ''
  return raw
}

initRecipeCardModal({
  openBtn: btnRecipeCard,
  overlay: recipeCardOverlay,
  closeBtn: recipeCardClose,
  dialogOverlay,
  canvas: recipeCardCanvas,
  resultImg,
  themeSelect: cardThemeSelect,
  borderSelect: cardBorderSelect,
  fontSelect: cardFontSelect,
  loadFontsBtn: cardLoadFontsBtn,
  captionInput: cardCaptionInput,
  showSim: cardShowSim,
  showSettings: cardShowSettings,
  showExif: cardShowExif,
  showCamera: cardShowCamera,
  downloadBtn: cardDownloadBtn,
  outputFormatSelect,
  outputSizeSelect,
  outputQualitySelect,
  outputColorSpaceSelect,
  getCamera: () => camera,
  getResultBlobUrl: () => resultBlobUrl,
  getRafFileName: () => rafFileName,
  getCurrentUIValues,
  getSettings,
  getLastParsedExif: () => lastParsedExif,
  showToast,
  log,
})

function openShortcutsModal() {
  shortcutsOverlay.classList.add('visible')
}
function closeShortcutsModal() {
  shortcutsOverlay.classList.remove('visible')
}
btnShortcuts.addEventListener('click', openShortcutsModal)
wireModalDismiss(shortcutsOverlay, shortcutsClose, dialogOverlay, closeShortcutsModal)

// ? opens/closes shortcut cheat sheet; Ctrl/Cmd+S triggers full Render & Download
document.addEventListener('keydown', (e) => {
  if (isEditableTarget(e.target, true)) return
  if (!e.ctrlKey && !e.metaKey && !e.altKey && !anyModalOpen() && !mobileQuery.matches) {
    if (e.key === '[') {
      e.preventDefault()
      leftSidebarCollapsed = !leftSidebarCollapsed
      applySidebarLayout(true)
      return
    }
    if (e.key === ']') {
      e.preventDefault()
      rightSidebarCollapsed = !rightSidebarCollapsed
      applySidebarLayout(true)
      return
    }
    if (e.key.toLowerCase() === 'h') {
      e.preventDefault()
      const collapseBoth = !leftSidebarCollapsed || !rightSidebarCollapsed
      leftSidebarCollapsed = collapseBoth
      rightSidebarCollapsed = collapseBoth
      applySidebarLayout(true)
      return
    }
  }
  if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (shortcutsOverlay.classList.contains('visible')) {
      e.preventDefault()
      closeShortcutsModal()
    } else if (!anyModalOpen()) {
      e.preventDefault()
      openShortcutsModal()
    }
    return
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
    if (anyModalOpen()) return
    e.preventDefault()
    if (camera?.rafLoaded && !btnFullRender.disabled) {
      doFullRender()
    }
  }
})

wireModalDismiss(settingsOverlay, settingsClose, dialogOverlay, closeSettingsModal)

const recipeLibrary = initRecipeLibraryModal({
  overlay: recipeOverlay,
  closeBtn: recipeClose,
  dialogOverlay,
  saveToLibraryBtn: btnSaveToLibrary,
  clearCustomBtn: btnClearCustomRecipes,
  searchInput: recipeSearchInput,
  simFilter: recipeSimFilter,
  chipsEl: recipeChipsEl,
  gridEl: recipeGridEl,
  getStore: () => store,
  getWorkingCopies: () => workingCopies,
  getCurrentUIValues,
  getDefaultRecipeName: getDefaultRecipeCardName,
  canSaveCurrent: () => Boolean(activeId || tryingRecipeName || camera?.rafLoaded),
  tryRecipe: (name, values, isCustom) => {
    activeId = null
    tryingRecipeName = name
    applyToUI(name, values)
    updateDRConstraints()
    renderPresetList()
    updatePresetBar()
    updateOfflineControlsHint()
    pushHistory(getCurrentUIValues())
    schedulePreview()
    log(isCustom ? `Trying saved recipe "${name}"` : `Trying recipe "${name}"`)
  },
  selectPreset,
  flushSaveLocal,
  renderPresetList,
  updatePresetBar,
  showDialog,
  promptTextDialog,
  showToast,
  log,
})

previewModeSelect.addEventListener('change', () => {
  savePrefs()
  if (autoRenderCheckbox.checked && camera?.rafLoaded) {
    if (mobileQuery.matches) {
      mobilePreviewDirty = true
    } else {
      doPreview(true)
    }
  }
})
outputFormatSelect.addEventListener('change', () => {
  updateOutputQualityVisibility()
  updateOutputSummaryPill()
  savePrefs()
})
outputSizeSelect.addEventListener('change', () => {
  updateOutputSummaryPill()
  savePrefs()
})
outputQualitySelect.addEventListener('change', () => {
  updateOutputSummaryPill()
  savePrefs()
})
outputColorSpaceSelect.addEventListener('change', savePrefs)

function getPreviewConvertOptions(): ConvertOptions {
  const mode = previewModeSelect.value
  if (mode === 'thumb') return { fullResolution: false, thumbnail: true, cancellable: true }
  if (mode === 'full')  return { fullResolution: true, thumbnail: false, timeoutMs: 60_000, cancellable: true }
  return { fullResolution: false, thumbnail: false, cancellable: true }
}

function getPreviewProfileOverrides(): Partial<ConversionParams> {
  if (previewModeSelect.value === 'full') {
    return {
      fileType: FileType.JPEG,
      imageQuality: ImageQuality.Fine,
    }
  }
  return { fileType: FileType.JPEG }
}

function getRenderProfileOverrides(): Partial<ConversionParams> {
  const fileType = parseInt(outputFormatSelect.value) || FileType.JPEG
  const isTiff = fileType === FileType.TIFF8 || fileType === FileType.TIFF16
  const overrides: Partial<ConversionParams> = {
    fileType,
    imageSize: parseInt(outputSizeSelect.value) || ImageSize.L_3x2,
    colorSpace: parseInt(outputColorSpaceSelect.value) || ColorSpace.sRGB,
  }
  if (!isTiff) {
    overrides.imageQuality = parseInt(outputQualitySelect.value) || ImageQuality.Fine
  }
  return overrides
}

// ==========================================================================
// Slider wiring
// ==========================================================================

for (const [key, s] of Object.entries(sliders)) {
  s.input.addEventListener('input', () => {
    const val = parseFloat(s.input.value)
    if (key === 'wbColorTemp') {
      s.display.textContent = clampKelvin(val) + 'K'
    } else if (key === 'exposure') {
      const ev = evThirdStepToMillistops(val) / 1000
      s.display.textContent = (ev > 0 ? '+' : '') + ev.toFixed(1)
    } else {
      s.display.textContent = (val > 0 ? '+' : '') + val.toString()
    }
  })
}

wbModeSelect.addEventListener('change', () => {
  wbColorTempGroup.hidden = parseInt(wbModeSelect.value) !== WBMode.ColorTemp
})

// Show/hide color vs mono controls based on film sim (Sepia hides both Color and Mono WC/MG)
function updateMonoControls() {
  const sim = parseInt(filmSimSelect.value) || 0
  colorGroup.hidden = NO_COLOR_SIMS.has(sim)
  const hasMonoTone = MONOCHROME_TONE_SIMS.has(sim)
  monoWCGroup.hidden = !hasMonoTone
  monoMGGroup.hidden = true
}

function setWbShiftPadOpen(open: boolean) {
  wbShiftPadWrap.hidden = !open
  wbShiftToggle.setAttribute('aria-expanded', String(open))
}
wbShiftToggle.addEventListener('click', () => setWbShiftPadOpen(wbShiftPadWrap.hidden))

const wbShiftPad = createShiftPad({
  canvas: $<HTMLCanvasElement>('wb-shift-pad'),
  readout: $('wb-shift-readout'),
  xLabel: 'R',
  yLabel: 'B',
  axes: ['Cy', 'R', 'B', 'Ye'],
  colors: [[56, 189, 248], [239, 68, 68], [59, 130, 246], [234, 179, 8]],
  max: 9,
  onChange: (r, b) => {
    sliders.wbShiftR.input.value = String(r)
    sliders.wbShiftB.input.value = String(b)
    checkDirty()
    updateModifiedIndicators()
    schedulePreview()
  },
  onCommit: () => {
    pushHistory(getCurrentUIValues())
  },
})

const monoShiftPad = createShiftPad({
  canvas: $<HTMLCanvasElement>('mono-shift-pad'),
  readout: $('mono-shift-readout'),
  xLabel: 'WC',
  yLabel: 'MG',
  axes: ['C', 'W', 'M', 'G'],
  colors: [[96, 165, 250], [217, 159, 89], [217, 70, 239], [74, 222, 128]],
  max: 18,
  onChange: (wc, mg) => {
    sliders.monoWC.input.value = String(wc)
    sliders.monoMG.input.value = String(mg)
    checkDirty()
    updateModifiedIndicators()
    schedulePreview()
  },
  onCommit: () => {
    pushHistory(getCurrentUIValues())
  },
})

filmSimSelect.addEventListener('change', updateMonoControls)

// Adjust tone step and monochromatic slider ranges for X-Processor 5 vs older bodies
// Highlight/Shadow range is -2.0..+4.0 on all bodies (0.5 steps on XP5, integer on older).
function updateProcessorRanges(xp5: boolean) {
  const toneMin = '-2'
  const toneStep = xp5 ? '0.5' : '1'
  sliders.highlights.input.min = toneMin
  sliders.highlights.input.step = toneStep
  sliders.shadows.input.min = toneMin
  sliders.shadows.input.step = toneStep

  const monoLimit = xp5 ? '18' : '9'
  sliders.monoWC.input.min = `-${monoLimit}`
  sliders.monoWC.input.max = monoLimit
  sliders.monoMG.input.min = `-${monoLimit}`
  sliders.monoMG.input.max = monoLimit
  monoShiftPad.setMax(xp5 ? 18 : 9)
}

// Disable DR, Highlights, and Shadows when D-Range Priority is active
function updateDRPControls() {
  const active = (parseInt(dRangePriSelect.value) || 0) !== 0
  dynRangeSelect.disabled = active
  sliders.highlights.input.disabled = active
  sliders.shadows.input.disabled = active
  drpLockNote.hidden = !active
}

/**
 * Constrain Dynamic Range and D-Range Priority options to the loaded RAF's
 * captured DR (100/200/400). Camera C1–C7 preset editing stays unconstrained.
 */
function updateDRConstraints() {
  const isCameraPreset = activeId !== null && store.presets.get(activeId)?.origin === 'camera'
  const maxDR = isCameraPreset ? null : capturedMaxDR

  const rules: Array<[HTMLSelectElement, number, number, Record<number, string>, string]> = [
    [dynRangeSelect, 2, 200, DynRangeLabels, 'DR200+'],
    [dynRangeSelect, 3, 400, DynRangeLabels, 'DR400'],
    [dRangePriSelect, DRangePriority.Weak, 200, DRangePriorityLabels, 'DR200+'],
    [dRangePriSelect, DRangePriority.Strong, 400, DRangePriorityLabels, 'DR400'],
  ]
  for (const [select, optVal, reqDR, labels, reqLabel] of rules) {
    const opt = Array.from(select.options).find(o => parseInt(o.value) === optVal)
    if (!opt) continue
    const blocked = maxDR !== null && maxDR < reqDR
    opt.disabled = blocked
    opt.textContent = blocked ? `${labels[optVal]} (Requires ${reqLabel} RAW)` : labels[optVal]
  }

  const supportsHdr = !isCameraPreset && maxDR !== null && maxDR >= 800

  // Auto (0xFFFF) is only valid in C1–C7 camera slots (not in 0xD185 RAW conversion)
  const drAutoOpt = Array.from(dynRangeSelect.options).find(o => parseInt(o.value) === DynRange.Auto)
  if (drAutoOpt) {
    drAutoOpt.hidden = !isCameraPreset
    drAutoOpt.disabled = !isCameraPreset
  }

  // DR 800% (HDR) is only valid on multi-frame HDR800+ RAFs (hidden on regular RAFs & camera slots)
  const dr800Opt = Array.from(dynRangeSelect.options).find(o => parseInt(o.value) === DynRange.DR800)
  if (dr800Opt) {
    dr800Opt.hidden = !supportsHdr
    dr800Opt.disabled = !supportsHdr
  }

  // Plus (HDR800+) is only valid on multi-frame HDR800+ RAFs (hidden on regular RAFs & camera slots)
  const plusOpt = Array.from(dRangePriSelect.options).find(o => parseInt(o.value) === DRangePriority.Plus)
  if (plusOpt) {
    plusOpt.hidden = !supportsHdr
    plusOpt.disabled = !supportsHdr
  }

  // Auto (0x8000) is only valid in C1–C7 camera slots (not in 0xD185 RAW conversion)
  const autoOpt = Array.from(dRangePriSelect.options).find(o => parseInt(o.value) === DRangePriority.Auto)
  if (autoOpt) {
    autoOpt.hidden = !isCameraPreset
    autoOpt.disabled = !isCameraPreset
  }
}

dRangePriSelect.addEventListener('change', updateDRPControls)

// Show/hide grain size based on strength
grainStrengthSelect.addEventListener('change', () => {
  grainSizeGroup.hidden = parseInt(grainStrengthSelect.value) === 0
})

/** Compose combined GrainEffect value from the two selects. */
function getGrainEffectValue(): number {
  const strength = parseInt(grainStrengthSelect.value) || 0
  if (strength === 0) return 0 // Off
  const size = parseInt(grainSizeSelect.value) || 0
  return (size << 8) | strength
}

/** Decompose combined GrainEffect value into strength + size and set the selects. */
function setGrainEffectUI(combined: number) {
  const strength = combined & 0xFF
  const size = (combined >> 8) & 0xFF
  grainStrengthSelect.value = String(strength)
  grainSizeSelect.value = String(size)
  grainSizeGroup.hidden = strength === 0
}

// ==========================================================================
// Read current settings from UI
// ==========================================================================

function getSelectedKelvin(): number {
  return clampKelvin(parseInt(sliders.wbColorTemp.input.value) || 6300)
}

function getSelectedExposureMillistops(): number {
  return evThirdStepToMillistops(parseInt(sliders.exposure.input.value))
}

function getSettings(): ConversionParams {
  const params = presetValuesToConversionParams(getCurrentUIValues())
  const lmo = parseInt(lensModOptSelect.value)
  if (lmo === 1 || lmo === 2) params.lensModulationOpt = lmo
  return params
}

// ==========================================================================
// Preset system — UI helpers
// ==========================================================================

function getCurrentUIValues(): PresetUIValues {
  return {
    filmSimulation: filmSimSelect.value ? parseInt(filmSimSelect.value) : 0,
    dynamicRange: dynRangeSelect.value ? parseInt(dynRangeSelect.value) : 0,
    grainEffect: getGrainEffectValue(),
    smoothSkin: smoothSkinSelect.value ? parseInt(smoothSkinSelect.value) : 0,
    colorChrome: colorChromeSelect.value ? parseInt(colorChromeSelect.value) : 0,
    colorChromeFxBlue: ccFxBlueSelect.value ? parseInt(ccFxBlueSelect.value) : 0,
    whiteBalance: wbModeSelect.value ? parseInt(wbModeSelect.value) : 0,
    wbShiftR: parseInt(sliders.wbShiftR.input.value),
    wbShiftB: parseInt(sliders.wbShiftB.input.value),
    wbColorTemp: getSelectedKelvin(),
    highlightTone: parseFloat(sliders.highlights.input.value),
    shadowTone: parseFloat(sliders.shadows.input.value),
    color: parseInt(sliders.color.input.value),
    sharpness: parseInt(sliders.sharpness.input.value),
    noiseReduction: parseInt(sliders.noiseReduction.input.value),
    clarity: parseInt(sliders.clarity.input.value),
    exposure: getSelectedExposureMillistops() / 1000,
    dRangePriority: dRangePriSelect.value ? parseInt(dRangePriSelect.value) : 0,
    monoWC: parseInt(sliders.monoWC.input.value),
    monoMG: parseInt(sliders.monoMG.input.value),
  }
}

function applyToUI(name: string, vals: Readonly<PresetUIValues>) {
  filmSimSelect.value = vals.filmSimulation ? String(vals.filmSimulation) : ''
  updateMonoControls()
  wbModeSelect.value = String(vals.whiteBalance)
  dynRangeSelect.value = String(vals.dynamicRange)
  dRangePriSelect.value = String(vals.dRangePriority)
  updateDRPControls()
  setGrainEffectUI(vals.grainEffect)
  colorChromeSelect.value = String(vals.colorChrome)
  ccFxBlueSelect.value = String(vals.colorChromeFxBlue)
  smoothSkinSelect.value = String(vals.smoothSkin)
  wbColorTempGroup.hidden = vals.whiteBalance !== WBMode.ColorTemp

  setSlider('highlights', vals.highlightTone)
  setSlider('shadows', vals.shadowTone)
  setSlider('color', vals.color)
  setSlider('monoWC', vals.monoWC)
  setSlider('monoMG', vals.monoMG)
  setSlider('sharpness', vals.sharpness)
  setSlider('noiseReduction', vals.noiseReduction)
  setSlider('clarity', vals.clarity)
  setSlider('exposure', vals.exposure)
  setSlider('wbColorTemp', vals.wbColorTemp)
  setSlider('wbShiftR', vals.wbShiftR)
  setSlider('wbShiftB', vals.wbShiftB)
  wbShiftPad.setValue(vals.wbShiftR, vals.wbShiftB)
  if (vals.wbShiftR !== 0 || vals.wbShiftB !== 0) setWbShiftPadOpen(true)
  monoShiftPad.setValue(vals.monoWC, vals.monoMG)

  presetBarName.value = name
  updateModifiedIndicators()
}

function setSlider(key: string, value: number) {
  const s = sliders[key as keyof typeof sliders]
  if (!s) return
  if (key === 'wbColorTemp') {
    s.input.value = String(clampKelvin(value))
  } else if (key === 'exposure') {
    s.input.value = String(Math.max(-9, Math.min(9, Math.round(value * 3))))
  } else {
    s.input.value = String(value)
  }
  s.input.dispatchEvent(new Event('input'))
}

// ==========================================================================
// Preset system — core logic
// ==========================================================================

/** Get the display name for a preset (working copy name if dirty, else stored). */
function displayName(id: string): string {
  const wc = workingCopies.get(id)
  if (wc) return wc.name
  return store.presets.get(id)?.name ?? id
}

/** Is this preset dirty (has unsaved changes)? Local presets auto-save, so never shown as dirty. */
function isPresetDirty(id: string): boolean {
  if (!workingCopies.has(id)) return false
  const preset = store.presets.get(id)
  // Local presets auto-save to localStorage — not "dirty" from user's perspective
  if (preset?.origin === 'local') return false
  return true
}

/** Select a preset by ID. Set preview=false to skip re-render (e.g. after RAF load). */
function selectPreset(id: string, preview = true) {
  const working = workingCopies.get(id)
  const stored = store.presets.get(id)
  if (!working && !stored) return

  const source = working ?? stored!
  applyToUI(source.name, source.values)
  activeId = id
  updateDRConstraints()
  resetHistory(getCurrentUIValues())
  renderPresetList()
  updatePresetBar()
  if (preview) schedulePreview()
}

/** Check if the active preset has been modified, create/remove working copy. */
function checkDirty() {
  if (!activeId) return

  const snap = store.cameraSnapshots.get(activeId)
  const stored = store.presets.get(activeId)
  if (!snap && !stored) return

  const currentValues = getCurrentUIValues()
  const currentName = presetBarName.value

  const refValues = snap?.values ?? stored!.values
  const refName = snap?.name ?? stored!.name

  const wasDirty = workingCopies.has(activeId)

  if (currentName !== refName || valuesChanged(currentValues, refValues)) {
    workingCopies.set(activeId, { name: currentName, values: currentValues })
  } else {
    workingCopies.delete(activeId)
  }

  // Auto-save local preset edits (debounced to avoid localStorage thrash on keystrokes)
  const preset = store.presets.get(activeId)
  if (preset?.origin === 'local') {
    scheduleSaveLocal()
  }

  // Only full re-render if dirty state toggled (avoids DOM rebuild on every control change)
  if (wasDirty !== workingCopies.has(activeId)) {
    renderPresetList()
  }
  updatePresetBar()
}

/** Attach a dismissible dropdown menu to an anchor + button without leaking document listeners. */
function attachDropdown(
  anchor: HTMLElement,
  button: HTMLButtonElement,
  items: Array<{ label: string; onClick: () => void; disabled?: boolean }>,
) {
  let closeActive: (() => void) | null = null

  button.addEventListener('click', (e) => {
    e.stopPropagation()
    if (closeActive) {
      closeActive()
      return
    }

    const dropdown = document.createElement('div')
    dropdown.className = 'import-dropdown'

    const close = () => {
      dropdown.remove()
      document.removeEventListener('click', onOutsideClick)
      closeActive = null
    }
    const onOutsideClick = (ev: MouseEvent) => {
      if (!anchor.contains(ev.target as Node)) close()
    }

    for (const item of items) {
      const btn = document.createElement('button')
      btn.textContent = item.label
      if (item.disabled) btn.disabled = true
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        close()
        item.onClick()
      })
      dropdown.appendChild(btn)
    }

    anchor.appendChild(dropdown)
    closeActive = close
    setTimeout(() => {
      if (closeActive === close) document.addEventListener('click', onOutsideClick)
    }, 0)
  })
}

function makePresetActions(): HTMLElement {
  const wrap = document.createElement('div')

  const topRow = document.createElement('div')
  topRow.className = 'preset-top-row'

  const addBtn = document.createElement('button')
  addBtn.className = 'preset-add-btn'
  addBtn.textContent = '+ New'
  addBtn.addEventListener('click', addNewPreset)
  topRow.appendChild(addBtn)

  const libBtn = document.createElement('button')
  libBtn.className = 'preset-add-btn'
  libBtn.textContent = 'Library'
  libBtn.title = 'Browse curated Fujifilm recipes'
  libBtn.addEventListener('click', () => recipeLibrary.open())
  topRow.appendChild(libBtn)

  wrap.appendChild(topRow)

  const ioRow = document.createElement('div')
  ioRow.className = 'preset-io-row'

  // Import button with dropdown (From File / From Text)
  const importAnchor = document.createElement('div')
  importAnchor.className = 'import-dropdown-anchor'
  const importBtn = document.createElement('button')
  importBtn.textContent = 'Import'
  attachDropdown(importAnchor, importBtn, [
    { label: 'From File', onClick: () => importFromFile() },
    { label: 'From Text', onClick: () => showPasteOverlay() },
  ])
  importAnchor.appendChild(importBtn)
  ioRow.appendChild(importAnchor)

  // Export button with dropdown (Download File / Copy Link / Export All Camera)
  const exportAnchor = document.createElement('div')
  exportAnchor.className = 'import-dropdown-anchor'
  const exportBtn = document.createElement('button')
  exportBtn.textContent = 'Export'
  exportBtn.disabled = !activeId && store.slotCount === 0
  attachDropdown(exportAnchor, exportBtn, [
    { label: 'Download .filmkit', onClick: () => exportPreset(), disabled: !activeId },
    { label: 'Export X RAW Studio (.FP1)', onClick: () => exportPresetFp1(), disabled: !activeId },
    { label: 'Copy Link', onClick: () => copyShareLink(), disabled: !activeId },
    { label: 'Export All (Camera)', onClick: () => exportAllCameraSlots(), disabled: store.slotCount === 0 },
  ])
  exportAnchor.appendChild(exportBtn)
  ioRow.appendChild(exportAnchor)

  wrap.appendChild(ioRow)
  return wrap
}

// ==========================================================================
// Preset list rendering
// ==========================================================================

function renderPresetList() {
  presetListEl.replaceChildren()

  // Section 0: "From File" — RAF preset (if loaded)
  const rafId = store.rafPresetId
  if (rafId) {
    const header = document.createElement('div')
    header.className = 'preset-divider preset-divider-first'
    header.textContent = 'From File'
    presetListEl.appendChild(header)

    const item = document.createElement('div')
    item.className = 'preset-item preset-raf'
    if (rafId === activeId) item.classList.add('active')
    item.draggable = true
    item.dataset.presetId = rafId

    const slot = document.createElement('span')
    slot.className = 'preset-slot preset-slot-raf'
    slot.textContent = 'RAF'

    const name = document.createElement('span')
    name.className = 'preset-name'
    const dn = displayName(rafId)
    name.textContent = isPresetDirty(rafId) ? dn + ' *' : dn

    item.appendChild(el('span', '\u22ee\u22ee', 'preset-drag-handle'))
    item.appendChild(slot)
    item.appendChild(name)
    item.addEventListener('click', () => selectPreset(rafId))

    // RAF preset is draggable to local/camera (copy semantics handled by drop targets)
    wireDragSource(item, 'copy')
    presetListEl.appendChild(item)
  }

  // Section 1: Camera slots
  if (store.slotCount > 0) {
    const header = document.createElement('div')
    header.className = rafId ? 'preset-divider' : 'preset-divider preset-divider-first'
    header.textContent = 'Camera Slots'
    presetListEl.appendChild(header)
  }

  for (let i = 0; i < store.slotCount; i++) {
    const pid = store.slotMap[i]
    const item = document.createElement('div')
    item.className = 'preset-item'
    if (pid === activeId) item.classList.add('active')
    item.draggable = true
    item.dataset.slotIndex = String(i)
    if (pid) item.dataset.presetId = pid

    const slot = document.createElement('span')
    slot.className = 'preset-slot'
    slot.textContent = `C${i + 1}`

    const name = document.createElement('span')
    name.className = 'preset-name'
    if (pid) {
      const dn = displayName(pid)
      name.textContent = isPresetDirty(pid) ? dn + ' *' : dn
    } else {
      name.textContent = '(empty)'
      name.classList.add('preset-name-empty')
    }

    if (pid) item.appendChild(el('span', '\u22ee\u22ee', 'preset-drag-handle'))
    item.appendChild(slot)
    item.appendChild(name)

    if (pid) {
      item.addEventListener('click', () => selectPreset(pid))
    }

    wireSlotDrag(item, i)
    presetListEl.appendChild(item)
  }

  // "Save to Camera" button — right below camera slots (only visible when dirty)
  if (store.slotCount > 0) {
    presetListEl.appendChild(savePresetWrap)
    presetListEl.appendChild(el('div', 'Drag recipes between C1\u2013C7 and Local', 'preset-drag-hint'))
  }

  // Section 2: Local recipes — entire section is a drop target for camera/raf → local copy
  const unslotted = getUnslottedIds(store).filter(id => {
    const p = store.presets.get(id)
    return p && p.origin !== 'raf' // RAF preset shown in its own section
  }).sort((a, b) => displayName(a).localeCompare(displayName(b)))
  if (store.slotCount > 0 || unslotted.length > 0) {
    const localSection = document.createElement('div')
    localSection.className = 'preset-local-section'

    const divider = document.createElement('div')
    divider.className = 'preset-divider'
    divider.textContent = 'Local'
    localSection.appendChild(divider)

    wireLocalSectionDrop(localSection)

    for (const pid of unslotted) {
      const item = document.createElement('div')
      item.className = 'preset-item preset-local'
      if (pid === activeId) item.classList.add('active')
      item.draggable = true
      item.dataset.presetId = pid

      const name = document.createElement('span')
      name.className = 'preset-name'
      const dn = displayName(pid)
      name.textContent = isPresetDirty(pid) ? dn + ' *' : dn

      const del = document.createElement('button')
      del.className = 'preset-delete'
      del.textContent = '\u00d7'
      del.title = 'Delete recipe'
      del.setAttribute('aria-label', 'Delete recipe')
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        deleteLocalPreset(pid)
      })

      item.appendChild(el('span', '\u22ee\u22ee', 'preset-drag-handle'))
      item.appendChild(name)
      item.appendChild(del)
      item.addEventListener('click', () => selectPreset(pid))

      wireDragSource(item, 'copyMove')
      localSection.appendChild(item)
    }

    localSection.appendChild(makePresetActions())
    presetListEl.appendChild(localSection)
  } else {
    presetListEl.appendChild(makePresetActions())
  }
}

/** Create a new local recipe from current UI values. */
function addNewPreset() {
  const base = 'New Recipe'
  let name = base
  let n = 1
  const localNames = getLocalNames(store, workingCopies)
  while (localNames.has(name)) {
    n++
    name = `${base} ${n}`
  }

  const values = getCurrentUIValues()
  const id = addLocalPreset(store, name, values)
  flushSaveLocal()

  activeId = id
  presetBarName.value = name
  renderPresetList()
  updatePresetBar()

  presetBarName.disabled = false
  presetBarName.select()
}

/** Delete a local preset. */
function deleteLocalPreset(id: string) {
  if (!removePreset(store, id)) return

  workingCopies.delete(id)
  if (activeId === id) activeId = null

  flushSaveLocal()
  renderPresetList()
  updatePresetBar()
}

// ==========================================================================
// Preset file import/export (.filmkit / .json)
// ==========================================================================

/** Export the currently active preset to a .filmkit file. */
function exportPreset() {
  if (!activeId) return
  const wc = workingCopies.get(activeId)
  const preset = store.presets.get(activeId)
  const name = presetBarName.value || (wc?.name ?? preset?.name ?? 'Untitled')
  const values = wc?.values ?? preset?.values
  if (!values) return

  const data = {
    filmkit: 1,
    name,
    values: { ...values },
    _labels: {
      filmSimulation: FilmSimLabels[values.filmSimulation] ?? 'Unknown',
      whiteBalance: WBModeLabels[values.whiteBalance] ?? 'Unknown',
      dynamicRange: DynRangeLabels[values.dynamicRange] ?? 'Auto',
      grainEffect: grainLabel(values.grainEffect),
      colorChrome: ColorChromeLabels[values.colorChrome] ?? 'Unknown',
      colorChromeFxBlue: ColorChromeFxBlueLabels[values.colorChromeFxBlue] ?? 'Unknown',
      smoothSkin: SmoothSkinLabels[values.smoothSkin] ?? 'Unknown',
      dRangePriority: DRangePriorityLabels[values.dRangePriority] ?? 'Unknown',
    },
  }

  const safeName = name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'preset'
  downloadJsonFile(`${safeName}.filmkit`, data)
}

/** Export the currently active preset as a Fujifilm X RAW Studio .FP1 XML file. */
function exportPresetFp1() {
  if (!activeId) return
  const wc = workingCopies.get(activeId)
  const preset = store.presets.get(activeId)
  const name = presetBarName.value || (wc?.name ?? preset?.name ?? 'Untitled')
  const values = wc?.values ?? preset?.values
  if (!values) return

  const iop = cameraIopCode || (camera?.baseProfile ? readIOPCode(camera.baseProfile) ?? undefined : undefined)
  const xml = serializeFp1Xml(name, values, camera?.modelName || 'X-T5', iop)
  const safeName = name.replace(/[^a-zA-Z0-9_\- ]/g, '').trim() || 'preset'
  downloadBlob(new Blob([xml], { type: 'application/xml' }), `${safeName}.FP1`)
}

/** Copy a shareable `/#recipe.<encoded>` link for the active preset to clipboard. */
function copyShareLink() {
  if (!activeId) return
  const wc = workingCopies.get(activeId)
  const preset = store.presets.get(activeId)
  const name = presetBarName.value || (wc?.name ?? preset?.name ?? 'Untitled')
  const values = wc?.values ?? preset?.values
  if (!values) return

  recipeLibrary.copyRecipeUrlToClipboard(name, values, false)
}

/**
 * Import a parsed JSON object as a local preset.
 * Returns the preset name on success, or an error string on failure.
 */
function importFromJSON(
  data: unknown,
  fallbackName: string,
  select = true,
): { name: string; id: string; skipped?: boolean } | { error: string } {
  if (!data || typeof data !== 'object') return { error: 'Invalid data.' }
  const obj = data as Record<string, unknown>
  if (!obj.values || typeof obj.values !== 'object') {
    return { error: 'Invalid file: missing preset values.' }
  }

  const values = sanitizePresetValues(obj.values as Record<string, unknown>)
  const name = sanitizePresetName(obj.name, fallbackName)
  if (hasLocalDuplicate(store, name, values, workingCopies)) {
    return { name, id: '', skipped: true }
  }
  const id = addLocalPreset(store, name, values)
  flushSaveLocal()
  if (select) selectPreset(id)
  log(`Imported preset: "${name}"`)
  return { name, id }
}

/** Export all camera C1–C7 slots as a single .filmkit-backup.json bundle. */
function exportAllCameraSlots() {
  if (store.slotCount === 0) return
  const bk = buildBackupFromStore(store, workingCopies, camera?.modelName)
  const safeModel = (bk.cameraModel || 'camera').replace(/[^a-zA-Z0-9_\-]/g, '_')
  downloadJsonFile(`${safeModel}_slots_${bk.createdAt.slice(0, 10)}.filmkit-backup.json`, {
    ...bk,
    localPresets: [],
  })
  log(`Exported ${bk.slots.filter(Boolean).length} camera slots`)
}

/** Import one or more .filmkit or .json files as new local presets. */
async function importPresetFiles(files: File[]) {
  if (files.length === 0) return

  const imported: string[] = []
  const skipped: string[] = []
  const errors: string[] = []
  let lastImportedId: string | null = null

  for (const file of files) {
    try {
      const text = await file.text()
      if (/\.fp[123]$/i.test(file.name) || text.trimStart().startsWith('<?xml') || text.includes('<ConversionProfile')) {
        const parsedFp = parseFpXml(text, file.name.replace(/\.fp[123]$/i, ''))
        if (!parsedFp) {
          errors.push(`${file.name}: invalid X RAW Studio XML`)
          continue
        }
        const result = importFromJSON({ filmkit: 1, name: parsedFp.name, values: parsedFp.values }, parsedFp.name, false)
        if ('error' in result) {
          errors.push(`${file.name}: ${result.error}`)
        } else if (result.skipped) {
          skipped.push(result.name)
        } else {
          imported.push(result.name)
          lastImportedId = result.id
        }
        continue
      }
      const data = JSON.parse(text)
      // Gracefully route .filmkit-backup.json bundles to restoreBackup()
      const backup = parseBackupJson(data)
      if (backup) {
        await restoreBackup(backup)
        continue
      }
      const result = importFromJSON(data, file.name.replace(/\.(filmkit|json)$/i, ''), false)
      if ('error' in result) {
        errors.push(`${file.name}: ${result.error}`)
      } else if (result.skipped) {
        skipped.push(result.name)
      } else {
        imported.push(result.name)
        lastImportedId = result.id
      }
    } catch {
      errors.push(`${file.name}: invalid preset file`)
    }
  }

  if (lastImportedId) {
    selectPreset(lastImportedId)
  }

  if (files.length === 1) {
    if (errors.length) {
      await showDialog('Import Error', errors[0], [{ label: 'OK', primary: true }])
    } else if (skipped.length) {
      await showDialog('Already Exists', `"${skipped[0]}" is already in your local presets.`, [{ label: 'OK', primary: true }])
    } else if (imported.length) {
      await showDialog('Preset Imported', `"${imported[0]}" has been added to your local presets.`, [{ label: 'OK', primary: true }])
    }
    return
  }

  const wrap = el('div', undefined, 'parse-summary')
  if (imported.length) {
    const ok = el('div')
    ok.append(el('span', '\u2713 ', 'parse-ok'), `Imported ${imported.length} preset(s): ${imported.join(', ')}`)
    wrap.appendChild(ok)
  }
  if (skipped.length) {
    const sk = el('div')
    sk.append(el('span', '\u2014 ', 'parse-muted'), `Skipped ${skipped.length} duplicate(s): ${skipped.join(', ')}`)
    wrap.appendChild(sk)
  }
  for (const err of errors) {
    const row = el('div')
    row.append(el('span', '\u2717 ', 'parse-err'), err)
    wrap.appendChild(row)
  }
  if (wrap.childElementCount > 0) {
    await showDialog('Bulk Import Complete', wrap, [{ label: 'OK', primary: true }])
  }
}

async function importFromFile() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.filmkit,.json,.fp1,.fp2,.fp3,.FP1,.FP2,.FP3'
  input.multiple = true

  input.addEventListener('change', async () => {
    await importPresetFiles(Array.from(input.files ?? []))
  })

  input.click()
}

// ==========================================================================
// Paste import overlay
// ==========================================================================

function showPasteOverlay() {
  pasteNameInput.value = ''
  pasteTextarea.value = ''
  pasteImportBtn.disabled = true
  pasteOverlay.classList.add('visible')
  pasteNameInput.focus()
}

function hidePasteOverlay() {
  pasteOverlay.classList.remove('visible')
}

function updatePasteImportBtn() {
  pasteImportBtn.disabled = !pasteNameInput.value.trim() || !pasteTextarea.value.trim()
}
pasteNameInput.addEventListener('input', updatePasteImportBtn)
pasteTextarea.addEventListener('input', updatePasteImportBtn)

/** Build a DOM summary of the text parse result for the confirmation dialog. */
function buildParseSummary(result: ReturnType<typeof parseTextPreset>): HTMLElement {
  const wrap = el('div', undefined, 'parse-summary')

  const addLine = (...parts: Array<string | Node>) => {
    const row = document.createElement('div')
    for (const p of parts) {
      row.appendChild(typeof p === 'string' ? document.createTextNode(p) : p)
    }
    wrap.appendChild(row)
  }

  for (const r of result.recognized) {
    const fieldNames = r.fields.map(f => FIELD_LABELS[f] ?? f).join(', ')
    addLine(
      el('span', '\u2713', 'parse-ok'),
      ` ${r.line} `,
      el('span', `\u2192 ${fieldNames}`, 'parse-muted'),
    )
  }

  for (const u of result.unrecognized) {
    addLine(
      el('span', '\u2717', 'parse-err'),
      ` ${u} `,
      el('span', '(unrecognized)', 'parse-muted'),
    )
  }

  for (const ig of result.ignored) {
    addLine(el('span', `\u2014 ${ig} (ignored)`, 'parse-muted'))
  }

  return wrap
}

async function handlePasteImport() {
  const text = pasteTextarea.value.trim()
  const presetName = sanitizePresetName(pasteNameInput.value)
  if (!text || !pasteNameInput.value.trim()) return

  // Try JSON first (filmkit format)
  try {
    const data = JSON.parse(text)
    const result = importFromJSON(data, presetName)
    if ('error' in result) {
      await showDialog('Import Error', result.error, [{ label: 'OK', primary: true }])
    } else {
      hidePasteOverlay()
    }
    return
  } catch {
    // Not JSON — fall through to text parsing
  }

  // Text parsing (FXW format)
  const result = parseTextPreset(text)

  if (Object.keys(result.values).length === 0) {
    await showDialog('Import Error', 'No preset fields could be recognized from the text.', [{ label: 'OK', primary: true }])
    return
  }

  // Show summary for confirmation
  const summary = buildParseSummary(result)
  const choice = await showDialog(
    'Import Summary',
    summary,
    [{ label: 'Cancel' }, { label: 'Import', primary: true }],
  )

  if (choice !== 1) return

  const values = sanitizePresetValues(result.values)
  const id = addLocalPreset(store, presetName, values)
  flushSaveLocal()
  selectPreset(id)
  hidePasteOverlay()
  log(`Imported preset: "${presetName}"`)
}

wireModalDismiss(pasteOverlay, pasteCancelBtn, dialogOverlay, hidePasteOverlay)
pasteImportBtn.addEventListener('click', handlePasteImport)

btnTryAddLocal.addEventListener('click', () => {
  if (!tryingRecipeName) return
  const name = tryingRecipeName
  const values = getCurrentUIValues()
  if (hasLocalDuplicate(store, name, values, workingCopies)) {
    showToast(`"${name}" is already in Local recipes`)
    return
  }
  const id = addLocalPreset(store, name, values)
  flushSaveLocal()
  selectPreset(id, false)
  showToast(`Added "${name}" to Local recipes`)
  log(`Added "${name}" to Local recipes`)
})

trySlotSelect.addEventListener('change', () => {
  if (!tryingRecipeName || !trySlotSelect.value) return
  const slotIdx = parseInt(trySlotSelect.value)
  const slotId = store.slotMap[slotIdx]
  trySlotSelect.value = ''
  if (!slotId) return
  const name = tryingRecipeName
  workingCopies.set(slotId, { name, values: getCurrentUIValues() })
  selectPreset(slotId, false)
  showToast(`Staged "${name}" in C${slotIdx + 1}`)
  log(`Staged "${name}" in C${slotIdx + 1}`)
})

btnTryDismiss.addEventListener('click', () => {
  tryingRecipeName = null
  if (store.rafPresetId && store.presets.has(store.rafPresetId)) {
    selectPreset(store.rafPresetId)
  } else {
    updatePresetBar()
    updateOfflineControlsHint()
  }
})

/** Update the preset bar (right sidebar header). */
function updatePresetBar() {
  if (activeId) {
    tryingRecipeName = null
    presetBarName.disabled = false
    tryBarActions.hidden = true
    const dirty = isPresetDirty(activeId)
    presetDirtyEl.classList.toggle('visible', dirty)
    btnRevertPreset.classList.toggle('visible', dirty)
  } else if (tryingRecipeName) {
    presetBarName.value = `Trying "${tryingRecipeName}"`
    presetBarName.disabled = true
    presetDirtyEl.classList.remove('visible')
    btnRevertPreset.classList.remove('visible')
    tryBarActions.hidden = false
    if (store.slotCount > 0) {
      trySlotSelect.hidden = false
      trySlotSelect.replaceChildren()
      const ph = el('option', 'Slot\u2026')
      ph.value = ''
      trySlotSelect.appendChild(ph)
      for (let i = 0; i < store.slotCount; i++) {
        const opt = el('option', `C${i + 1}`)
        opt.value = String(i)
        trySlotSelect.appendChild(opt)
      }
    } else {
      trySlotSelect.hidden = true
    }
  } else {
    presetBarName.value = 'No recipe selected'
    presetBarName.disabled = true
    presetDirtyEl.classList.remove('visible')
    btnRevertPreset.classList.remove('visible')
    tryBarActions.hidden = true
  }

  const dirtySlots = getDirtySlots(store, workingCopies)
  const dirtyCount = dirtySlots.length
  savePresetWrap.hidden = store.slotCount === 0 || dirtyCount === 0
  btnSavePresets.disabled = dirtyCount === 0
  btnSavePresets.textContent = dirtyCount > 0
    ? `Save ${dirtyCount} slot${dirtyCount === 1 ? '' : 's'} to Camera`
    : 'Save to Camera'
  updateOfflineControlsHint()
}

// ==========================================================================
// Drag and drop
// ==========================================================================

/** Create an off-screen drag ghost showing just the preset name. */
function setDragImage(e: DragEvent, id: string) {
  const ghost = document.createElement('div')
  ghost.className = 'drag-ghost'
  ghost.textContent = displayName(id)
  document.body.appendChild(ghost)
  e.dataTransfer!.setDragImage(ghost, 0, 12)
  requestAnimationFrame(() => ghost.remove())
}

/** Wire shared drag source behavior (dragstart/dragend) on an item. */
function wireDragSource(item: HTMLElement, effectAllowed: string) {
  item.addEventListener('dragstart', (e) => {
    const pid = item.dataset.presetId
    if (!pid) { e.preventDefault(); return }
    draggedId = pid
    e.dataTransfer!.effectAllowed = effectAllowed as DataTransfer['effectAllowed']
    e.dataTransfer!.setData('text/plain', pid)
    setDragImage(e, pid)
    item.classList.add('dragging')
  })

  item.addEventListener('dragend', () => {
    draggedId = null
    item.classList.remove('dragging')
    clearDropTargets()
  })
}

function wireSlotDrag(item: HTMLElement, slotIndex: number) {
  wireDragSource(item, 'copyMove')

  // Slot is a drop target
  item.addEventListener('dragover', (e) => {
    e.preventDefault()
    e.dataTransfer!.dropEffect = draggedId && store.slotMap.includes(draggedId) ? 'move' : 'copy'
    item.classList.add('drag-over')
  })

  item.addEventListener('dragleave', () => {
    item.classList.remove('drag-over')
  })

  item.addEventListener('drop', (e) => {
    e.preventDefault()
    item.classList.remove('drag-over')
    const srcId = e.dataTransfer!.getData('text/plain')
    if (!srcId) return

    const sourceSlot = store.slotMap.indexOf(srcId)
    if (sourceSlot >= 0 && sourceSlot !== slotIndex) {
      // Same section (camera → camera): swap
      swapSlots(store, sourceSlot, slotIndex)
    } else if (sourceSlot < 0) {
      // Cross-section (local → camera): copy into the slot
      const displacedId = store.slotMap[slotIndex]
      const newSlotId = copyToSlot(store, srcId, slotIndex, workingCopies)
      if (displacedId) {
        workingCopies.delete(displacedId)
        if (activeId === displacedId && newSlotId) {
          activeId = newSlotId
        }
      }
      flushSaveLocal()
    }

    renderPresetList()
    updatePresetBar()
  })
}

function wireLocalSectionDrop(section: HTMLElement) {
  section.addEventListener('dragover', (e) => {
    if (!draggedId) return
    const preset = store.presets.get(draggedId)
    // Accept camera-slot or raf presets for copy to local
    if (preset && (preset.origin === 'camera' || preset.origin === 'raf')) {
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
      section.classList.add('drag-over')
    }
  })

  section.addEventListener('dragleave', (e) => {
    if (!section.contains(e.relatedTarget as Node)) {
      section.classList.remove('drag-over')
    }
  })

  section.addEventListener('drop', (e) => {
    e.preventDefault()
    section.classList.remove('drag-over')
    const srcId = e.dataTransfer!.getData('text/plain')
    if (!srcId) return

    const preset = store.presets.get(srcId)
    if (preset && (preset.origin === 'camera' || preset.origin === 'raf')) {
      copyToLocal(store, srcId, workingCopies)
      flushSaveLocal()
      renderPresetList()
      updatePresetBar()
    }
  })
}

function clearDropTargets() {
  presetListEl.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'))
}

// ==========================================================================
// Live preview
// ==========================================================================

let debounceTimer: ReturnType<typeof setTimeout> | null = null
const DEBOUNCE_MS = 400
const mobileQuery = window.matchMedia('(max-width: 900px)')
let mobilePreviewDirty = false

/** Check if the displayed image is stale (settings changed since last render). */
function updateNeedsRender() {
  if (!lastRenderedSettings || !resultPanel.classList.contains('visible')) {
    needsRenderText.classList.remove('visible')
    return
  }
  const current = getSettings()
  const stale = JSON.stringify(current) !== JSON.stringify(lastRenderedSettings)
  needsRenderText.classList.toggle('visible', stale)
}

function schedulePreview() {
  if (!camera?.rafLoaded) return
  if (!autoRenderCheckbox.checked) { updateNeedsRender(); return } // manual mode — user clicks Render
  // Mobile: defer render when user is on Presets/Controls tab; render immediately on Preview tab
  if (mobileQuery.matches && appEl.dataset.panel !== 'preview') {
    mobilePreviewDirty = true
    return
  }
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(doPreview, DEBOUNCE_MS)
}

let activeStatusCount = 0
let statusToken = 0

function beginRenderStatus(label: string): number {
  activeStatusCount++
  const token = ++statusToken
  previewStatus.textContent = label
  previewStatus.parentElement!.classList.add('active')
  return token
}

function endRenderStatus(token: number, errorText?: string) {
  activeStatusCount = Math.max(0, activeStatusCount - 1)
  if (activeStatusCount === 0) {
    previewStatus.parentElement!.classList.remove('active')
    if (token === statusToken) {
      previewStatus.textContent = errorText ?? ''
    }
  } else if (errorText && token === statusToken) {
    previewStatus.textContent = errorText
  }
}

let previewSeq = 0

async function doPreview(force = false) {
  if (!camera?.rafLoaded) return

  const settings = getSettings()
  const previewMode = previewModeSelect.value
  const cacheKey = `${rafCachePrefix}|${previewMode}|${JSON.stringify(settings)}`

  // Skip if settings haven't changed since last render (unless forced)
  if (!force && lastRenderedSettings) {
    if (JSON.stringify(settings) === JSON.stringify(lastRenderedSettings)) {
      needsRenderText.classList.remove('visible')
      return
    }
  }

  const seq = ++previewSeq

  // Instant LRU cache hit (revokes nothing, skips USB round-trip)
  const cached = previewCache.get(cacheKey)
  if (cached) {
    needsRenderText.classList.remove('visible')
    displayResultUrl(cached.url, cached.byteLength, cached.blob)
    lastRenderedSettings = settings
    return
  }

  needsRenderText.classList.remove('visible')
  const token = beginRenderStatus('Previewing\u2026')
  let errorText: string | undefined

  try {
    const previewParams: ConversionParams = { ...settings, ...getPreviewProfileOverrides() }
    const jpeg = await camera.reconvert(
      (base) => patchProfile(base, previewParams),
      getPreviewConvertOptions(),
    )
    if (seq !== previewSeq) return // superseded by newer cache hit or preview
    const url = showResult(jpeg)
    previewCache.set(cacheKey, { url, byteLength: jpeg.length, blob: lastResultBlob ?? undefined }, resultBlobUrl)
    lastRenderedSettings = settings
  } catch (err) {
    if (err instanceof CancelledError) {
      updateNeedsRender()
    } else {
      log(`Preview error: ${err}`)
      errorText = 'Error'
      updateNeedsRender()
    }
  } finally {
    endRenderStatus(token, errorText)
  }
}

async function doFullRender() {
  if (!camera?.rafLoaded) return

  btnFullRender.disabled = true
  const token = beginRenderStatus('Exporting photo\u2026')
  let errorText: string | undefined

  try {
    const settings = getSettings()
    const overrides = getRenderProfileOverrides()
    const renderParams: ConversionParams = { ...settings, ...overrides }
    const requestedType = overrides.fileType ?? FileType.JPEG
    const isTiff16 = requestedType === FileType.TIFF16

    const bytes = await camera.reconvert(
      (base) => patchProfile(base, renderParams),
      { fullResolution: true, thumbnail: false, timeoutMs: isTiff16 ? 90_000 : 60_000, cancellable: false },
    )

    const container = detectImageContainer(bytes) ?? 'jpeg'
    const info = CONTAINER_INFO[container]
    const expectedContainer = fileTypeToContainer(requestedType)

    if (container !== expectedContainer) {
      log(`Warning: camera returned ${info.label} instead of requested ${FileTypeLabels[requestedType] ?? requestedType}`)
    }

    const baseName = rafFileName.replace(/\.RAF$/i, '')
    const filename = `${baseName}_rendered${info.ext}`

    // Dedicated download Blob URL with deferred revoke so subsequent previews never break Save-As
    downloadBlob(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: info.mime }), filename, 60_000)

    if (container === 'jpeg') {
      showResult(bytes)
      lastRenderedSettings = settings
      needsRenderText.classList.remove('visible')
    }
  } catch (err) {
    if (!(err instanceof CancelledError)) {
      log(`Render error: ${err}`)
      errorText = 'Render failed'
    }
  } finally {
    endRenderStatus(token, errorText)
    btnFullRender.disabled = false
  }
}

// ==========================================================================
// Undo / Redo history for editing controls
// ==========================================================================

const MAX_HISTORY = 50
let historyStack: PresetUIValues[] = []
let historyIndex = -1

function resetHistory(initial?: PresetUIValues) {
  historyStack = initial ? [{ ...initial }] : []
  historyIndex = initial ? 0 : -1
}

function pushHistory(values: PresetUIValues) {
  const current = historyStack[historyIndex]
  if (current && !valuesChanged(values, current)) return
  historyStack = historyStack.slice(0, historyIndex + 1)
  historyStack.push({ ...values })
  if (historyStack.length > MAX_HISTORY) {
    historyStack.shift()
  }
  historyIndex = historyStack.length - 1
}

function applyHistoryEntry(idx: number) {
  const entry = historyStack[idx]
  if (!entry) return
  historyIndex = idx
  applyToUI(presetBarName.value, entry)
  checkDirty()
  schedulePreview()
}

document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return
  if (anyModalOpen() || isEditableTarget(e.target, true)) return
  const key = e.key.toLowerCase()
  if (key === 'z' && !e.shiftKey) {
    if (historyIndex > 0) {
      e.preventDefault()
      applyHistoryEntry(historyIndex - 1)
    }
  } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
    if (historyIndex < historyStack.length - 1) {
      e.preventDefault()
      applyHistoryEntry(historyIndex + 1)
    }
  }
})

// ==========================================================================
// Changed-from-As-Shot indicators & per-setting reset
// ==========================================================================

let asShotValues: PresetUIValues | null = null

const CONTROL_FIELDS: Array<{ el: HTMLElement; field: keyof PresetUIValues }> = [
  { el: filmSimSelect, field: 'filmSimulation' },
  { el: wbModeSelect, field: 'whiteBalance' },
  { el: sliders.wbColorTemp.input, field: 'wbColorTemp' },
  { el: sliders.wbShiftR.input, field: 'wbShiftR' },
  { el: sliders.wbShiftB.input, field: 'wbShiftB' },
  { el: sliders.exposure.input, field: 'exposure' },
  { el: dynRangeSelect, field: 'dynamicRange' },
  { el: dRangePriSelect, field: 'dRangePriority' },
  { el: sliders.highlights.input, field: 'highlightTone' },
  { el: sliders.shadows.input, field: 'shadowTone' },
  { el: sliders.color.input, field: 'color' },
  { el: sliders.monoWC.input, field: 'monoWC' },
  { el: sliders.monoMG.input, field: 'monoMG' },
  { el: sliders.sharpness.input, field: 'sharpness' },
  { el: sliders.noiseReduction.input, field: 'noiseReduction' },
  { el: sliders.clarity.input, field: 'clarity' },
  { el: grainStrengthSelect, field: 'grainEffect' },
  { el: grainSizeSelect, field: 'grainEffect' },
  { el: colorChromeSelect, field: 'colorChrome' },
  { el: ccFxBlueSelect, field: 'colorChromeFxBlue' },
  { el: smoothSkinSelect, field: 'smoothSkin' },
]

function resetSingleSetting(field: keyof PresetUIValues) {
  const current = getCurrentUIValues()
  const target = asShotValues ? asShotValues[field] : PRESET_DEFAULTS[field]
  if (Math.abs(current[field] - target) < 1e-6) return
  applyToUI(presetBarName.value, { ...current, [field]: target })
  pushHistory(getCurrentUIValues())
  checkDirty()
  schedulePreview()
}

// Inject accent dot + double-click reset on every editing control
for (const { el, field } of CONTROL_FIELDS) {
  const group = el.closest('.control')
  const labelRow = group?.querySelector('.control-label')
  const labelSpan = labelRow?.querySelector('span:first-child')
  if (labelRow && labelSpan && !labelRow.querySelector('.modified-dot')) {
    const wrap = document.createElement('span')
    wrap.className = 'control-label-left'
    labelSpan.parentNode!.insertBefore(wrap, labelSpan)
    wrap.appendChild(labelSpan)

    const dot = document.createElement('button')
    dot.type = 'button'
    dot.className = 'modified-dot'
    dot.title = 'Modified from As Shot — click to reset'
    dot.setAttribute('aria-label', 'Reset to As Shot')
    dot.addEventListener('click', (e) => {
      e.stopPropagation()
      resetSingleSetting(field)
    })
    wrap.appendChild(dot)

    labelRow.addEventListener('dblclick', () => resetSingleSetting(field))
  }
  if (el instanceof HTMLInputElement && el.type === 'range') {
    el.addEventListener('dblclick', () => resetSingleSetting(field))
  }
}

function updateModifiedIndicators() {
  const current = getCurrentUIValues()
  const modifiedFields = new Set<keyof PresetUIValues>()
  for (const { el, field } of CONTROL_FIELDS) {
    const group = el.closest('.control')
    if (!group) continue
    const modified = asShotValues !== null && Math.abs(current[field] - asShotValues[field]) > 1e-6
    group.classList.toggle('modified', modified)
    if (modified) modifiedFields.add(field)
  }
  const count = modifiedFields.size
  btnResetAsShot.hidden = count === 0
  btnResetAsShot.classList.toggle('visible', count > 0)
  if (count > 0) {
    btnResetAsShot.textContent = `Reset ${count}`
  }
}

btnResetAsShot.addEventListener('click', () => {
  if (!asShotValues) return
  applyToUI(presetBarName.value, asShotValues)
  updateDRConstraints()
  pushHistory(getCurrentUIValues())
  checkDirty()
  schedulePreview()
  showToast('Reset to As Shot')
})

// Attach to all controls — preview + dirty detection + history
const allSelects = [filmSimSelect, wbModeSelect, dynRangeSelect, dRangePriSelect, grainStrengthSelect, grainSizeSelect, colorChromeSelect, ccFxBlueSelect, smoothSkinSelect]
for (const sel of allSelects) {
  sel.addEventListener('change', () => { updateModifiedIndicators(); pushHistory(getCurrentUIValues()); checkDirty(); schedulePreview() })
}
lensModOptSelect.addEventListener('change', () => schedulePreview())
for (const s of Object.values(sliders)) {
  s.input.addEventListener('change', () => { updateModifiedIndicators(); pushHistory(getCurrentUIValues()); checkDirty(); schedulePreview() })
}
presetBarName.addEventListener('input', () => checkDirty())

// ==========================================================================
// WebUSB check
// ==========================================================================

if (!USBTransport.isSupported()) {
  browserWarning.hidden = false
  btnConnect.disabled = true
}

// ==========================================================================
// Event handlers
// ==========================================================================

btnConnect.addEventListener('click', async () => {
  showLoading('Connecting\u2026')
  log('--- Connecting ---')

  camera = new FujiCamera(log)
  let result: { ok: true } | { ok: false; error: string }
  try {
    result = await camera.connect()
  } catch (err) {
    log(`Connection error: ${err}`)
    await camera.disconnect(true).catch(() => {})
    camera = null
    hideLoading()
    updateUI()
    return
  }

  if (!result.ok) {
    camera = null
    hideLoading()
    updateUI()

    // Show platform-aware error dialog for interface-busy errors
    if (result.error === 'interface-busy') {
      const isMac = /Mac/i.test(navigator.platform) || /Mac/i.test(navigator.userAgent)
      const message = isMac
        ? dialogNodes(
            'Another application is using the camera\'s USB connection.',
            el('br'), el('br'),
            el('b', 'To fix this on macOS:'), el('br'),
            '1. Quit any camera apps (X RAW Studio, Capture One, Photos)', el('br'),
            '2. Unplug and re-plug the camera, then try connecting again', el('br'),
            '3. If that doesn\'t work, run in Terminal:', el('br'),
            el('code', 'killall ptpcamerad', 'dialog-code'), el('br'),
            'then try connecting again immediately',
          )
        : 'Failed to claim the USB interface. Another application or driver may be using the camera'
      await showDialog('Connection Failed', message, [{ label: 'OK', primary: true }])
    }
    return
  }

  const usbModeMsg = (lead: string) => dialogNodes(
    lead, el('br'), el('br'),
    'On your camera, go to:', el('br'),
    el('b', 'Network/USB Setting \u2192 Connection Mode \u2192 USB Raw Conv./Backup Restore'),
    el('br'), el('br'),
    'Then disconnect and reconnect.',
  )

  showLoading('Loading recipes\u2026')
  try {
    const scanned = await camera.scanPresets()
    if (scanned.length === 0 && camera.supportedProperties.has(0xD18C)) {
      // Camera advertises preset support but returned nothing — wrong USB mode
      hideLoading()
      log('No presets found — camera may be in wrong USB mode')
      await showDialog(
        'Camera Mode Error',
        usbModeMsg('Failed to read camera presets. Your camera may be in the wrong USB mode.'),
        [{ label: 'OK', primary: true }],
      )
    } else if (scanned.length === 0) {
      // Camera doesn't support preset properties — still allow RAF conversion
      hideLoading()
      log(`${camera.modelName}: preset editing not supported — RAW conversion available`)
      await showDialog(
        'Limited Support',
        dialogNodes(
          'Connected to ', el('b', camera.modelName),
          '. This camera does not support preset editing via USB, but RAW conversion is available.',
          el('br'), el('br'),
          'You can load a RAF file and convert it using the controls on the right.',
        ),
        [{ label: 'OK', primary: true }],
      )
    } else {
      store = createStoreFromScan(scanned)
      workingCopies.clear()
      activeId = null
      renderPresetList()
      updatePresetBar()
    }
    // Detect X-Processor 5 IOPCode immediately on connect (prop 0xD184) before any RAF is loaded
    if (camera.supportedProperties.has(0xD184)) {
      const iopProp = await camera.readProperty(0xD184)
      if (iopProp && typeof iopProp.value === 'string') {
        cameraIopCode = iopProp.value.trim()
        const iop = parseInt(cameraIopCode, 16)
        if (!Number.isNaN(iop)) {
          cameraIsXP5 = (iop & 0x00ffff00) === 0x00179500
          updateProcessorRanges(cameraIsXP5)
        }
      }
    }
    try {
      const info = await camera.getDeviceInfo()
      cameraFirmware = info.deviceVersion
    } catch {
      // Non-fatal
    }
  } catch (err) {
    log(`Preset scan error: ${err}`)
    hideLoading()
    await showDialog(
      'Camera Mode Error',
      usbModeMsg('Failed to read camera properties. Your camera may be in the wrong USB mode.'),
      [{ label: 'OK', primary: true }],
    )
  }

  hideLoading()
  startHeartbeat()
  startBatteryRefresh()
  updateUI()
})

// ==========================================================================
// Connection heartbeat — detect camera disconnect
// ==========================================================================

let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let heartbeatInFlight = false
let heartbeatFailures = 0
const HEARTBEAT_MS = 3000

function startHeartbeat() {
  stopHeartbeat()
  heartbeatTimer = setInterval(async () => {
    if (!camera?.connected || heartbeatInFlight) return
    heartbeatInFlight = true
    // Use the command queue to avoid concurrent USB I/O
    try {
      await camera.heartbeat()
      heartbeatFailures = 0
    } catch {
      heartbeatFailures++
      if (heartbeatFailures < 2) {
        log('Heartbeat missed — retrying once...')
        return
      }
      log('--- Camera connection lost ---')
      stopHeartbeat()
      const lost = camera
      camera = null
      lost?.disconnect().catch(() => {}).finally(() => resetApp())
    } finally {
      heartbeatInFlight = false
    }
  }, HEARTBEAT_MS)
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }
  heartbeatInFlight = false
  heartbeatFailures = 0
}

/** Reset all state to disconnected. Called on manual disconnect or USB unplug. */
function resetApp() {
  stopHeartbeat()
  stopBatteryRefresh()
  cameraBatteryPct = null
  cameraFirmware = ''
  cameraIopCode = ''
  cameraIsXP5 = null
  cameraBatteryEl.hidden = true
  batchAbort?.abort()
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
  mobilePreviewDirty = false
  rafLoadSeq++
  clearFolderState()
  camera = null
  rafData = null
  rafFileName = ''
  currentFileHandle = null
  store = createEmptyStore()
  workingCopies.clear()
  activeId = null
  tryingRecipeName = null

  // Clear UI (restore full XP5 slider range offline to match index.html defaults)
  updateProcessorRanges(true)
  capturedMaxDR = null
  updateDRConstraints()
  asShotValues = null
  updateModifiedIndicators()
  resetZoom()
  lastParsedExif = null
  exifStrip.textContent = ''
  histogramSection.hidden = true
  lensModOptSelect.value = '1'
  if (resultBlobUrl && !previewCache.hasUrl(resultBlobUrl)) { URL.revokeObjectURL(resultBlobUrl) }
  resultBlobUrl = null
  lastResultBlob = null
  activePhotoName = null
  previewCache.clear()
  rafCachePrefix = ''
  resetHistory()
  if (originalBlobUrl) { URL.revokeObjectURL(originalBlobUrl); originalBlobUrl = null }
  clearPinnedA()
  splitMode = false
  updateSplitOverlay()
  zebraCanvas.hidden = true
  originalPreviewMode = null
  originalRefreshPromise = null
  showingOriginal = false
  holdComparing = false
  originalBadge.classList.remove('visible')
  resultPanel.classList.remove('visible')
  canvasEmpty.hidden = false
  lastRenderedSettings = null
  needsRenderText.classList.remove('visible')
  activeStatusCount = 0
  statusToken++
  previewStatus.textContent = ''
  previewStatus.parentElement!.classList.remove('active')
  hideLoading()

  renderPresetList()
  updatePresetBar()
  renderRecentFiles()
  updateUI()
}

btnDisconnect.addEventListener('click', async () => {
  if (!camera) return
  log('--- Disconnecting ---')
  await camera.disconnect()
  resetApp()
})

// Handle physical USB disconnect (camera unplugged) — match our device and skip CloseSession
navigator.usb?.addEventListener('disconnect', (e: USBConnectionEvent) => {
  if (camera && (!camera.usbDevice || e.device === camera.usbDevice)) {
    log('--- Camera disconnected ---')
    camera.disconnect(true).catch(() => {}).finally(() => resetApp())
  }
})

// Close PTP session and flush pending local preset edits on page unload
window.addEventListener('beforeunload', () => {
  flushSaveLocal()
  camera?.emergencyClose()
})

btnRevertPreset.addEventListener('click', () => {
  if (!activeId) return
  const snap = store.cameraSnapshots.get(activeId)
  const stored = store.presets.get(activeId)
  if (!snap && !stored) return

  workingCopies.delete(activeId)
  const source = snap ?? stored!
  applyToUI(source.name, source.values)
  pushHistory(getCurrentUIValues())
  renderPresetList()
  updatePresetBar()
  schedulePreview()
})

btnSavePresets.addEventListener('click', async () => {
  if (!camera) return

  const dirtySlots = getDirtySlots(store, workingCopies)
  if (dirtySlots.length === 0) return

  // Pre-write per-slot diff confirmation dialog
  const choice = await showDialog(
    'Save to Camera',
    buildPreWriteDiffNode(store, workingCopies, dirtySlots),
    [{ label: 'Cancel' }, { label: 'Save to Camera', primary: true }],
  )
  if (choice !== 1) return

  btnSavePresets.disabled = true
  showLoading('Saving recipes\u2026')
  stopHeartbeat()
  let allOk = true

  try {
    for (const slotIdx of dirtySlots) {
      const presetId = store.slotMap[slotIdx]
      if (!presetId) continue

      const wc = workingCopies.get(presetId)
      const preset = store.presets.get(presetId)
      const name = wc?.name ?? preset?.name ?? `C${slotIdx + 1}`
      const values = wc?.values ?? preset?.values
      if (!values) continue

      const baseRaw = store.rawSettings.get(slotIdx) ?? undefined
      const rawProps = translateUIToPresetProps(values, baseRaw)

      showLoading(`Saving C${slotIdx + 1}: "${name}"\u2026`)
      log(`Writing C${slotIdx + 1}: "${name}"\u2026`)

      const result = await camera.writePreset(slotIdx + 1, name, rawProps)

      for (const w of result.warnings) log(`  warning: ${w}`)

      if (!result.ok) {
        log(`  FAILED: ${result.warnings[result.warnings.length - 1]}`)
        allOk = false
        hideLoading()
        await showDialog('Save Failed', `C${slotIdx + 1} failed. Remaining slots not written.\n\n${result.warnings.join('\n')}`, [{ label: 'OK', primary: true }])
        break
      }
      log(`  C${slotIdx + 1} OK`)
    }

    if (allOk) {
      // Remember which slot was selected so we can re-select after rescan
      const prevSlotIdx = activeId ? store.slotMap.indexOf(activeId) : -1

      // Flush pending local preset edits & preserve loaded RAF preset across rescan
      flushSaveLocal()
      const prevRafPreset = store.rafPresetId ? store.presets.get(store.rafPresetId) ?? null : null
      const prevRafWc = store.rafPresetId ? workingCopies.get(store.rafPresetId) ?? null : null
      const wasRafActive = activeId !== null && activeId === store.rafPresetId

      // Re-scan to refresh store from actual camera state
      showLoading('Verifying\u2026')
      log('Re-scanning recipes to confirm\u2026')
      try {
        const scanned = await camera.scanPresets()
        store = createStoreFromScan(scanned)
        workingCopies.clear()

        let restoredRafId: string | null = null
        if (prevRafPreset) {
          const { id } = setRafPreset(store, prevRafPreset.name, { ...prevRafPreset.values })
          restoredRafId = id
          if (prevRafWc) workingCopies.set(id, { name: prevRafWc.name, values: { ...prevRafWc.values } })
        }

        // Re-select the preset at the same slot or restored RAF preset (IDs change across rescans)
        const newId = wasRafActive
          ? restoredRafId
          : (prevSlotIdx >= 0 ? store.slotMap[prevSlotIdx] : null)
        if (newId && store.presets.has(newId)) {
          selectPreset(newId, false)
        } else {
          activeId = null
          renderPresetList()
          updatePresetBar()
        }

        showToast('Saved to camera')
        log('Save complete')
      } catch (err) {
        log(`Re-scan error: ${err}`)
      }
    }
  } finally {
    hideLoading()
    if (camera?.connected) startHeartbeat()
    updateUI()
    updatePresetBar()
  }
})

btnScanProps.addEventListener('click', async () => {
  if (!camera) return
  btnScanProps.disabled = true
  btnScanProps.textContent = 'Scanning\u2026'

  try {
    // Dump supported operations (especially vendor 0x9xxx)
    const info = await camera.getDeviceInfo()
    log('--- Supported Operations ---')
    const stdOps: Record<number, string> = {
      0x1001: 'GetDeviceInfo', 0x1002: 'OpenSession', 0x1003: 'CloseSession',
      0x1004: 'GetStorageIDs', 0x1005: 'GetStorageInfo', 0x1006: 'GetNumObjects',
      0x1007: 'GetObjectHandles', 0x1008: 'GetObjectInfo', 0x1009: 'GetObject',
      0x100B: 'DeleteObject', 0x100C: 'SendObjectInfo', 0x100D: 'SendObject',
      0x1014: 'GetDevicePropDesc', 0x1015: 'GetDevicePropValue',
      0x1016: 'SetDevicePropValue', 0x1017: 'ResetDevicePropValue',
      0x900C: 'Fuji:SendObjectInfo', 0x900D: 'Fuji:SendObject2',
    }
    for (const op of info.operations) {
      const hex = '0x' + op.toString(16).toUpperCase().padStart(4, '0')
      const name = stdOps[op]
      if (name) {
        log(`  ${hex} ${name}`)
      } else if (op >= 0x9000) {
        log(`  ${hex} ** VENDOR OPERATION (unknown) **`)
      } else {
        log(`  ${hex} (standard, unnamed)`)
      }
    }
    log(`--- ${info.operations.length} operations ---`)

    log('--- Supported Properties (DeviceInfo) ---')
    for (const pid of info.properties) {
      const hex = '0x' + pid.toString(16).toUpperCase().padStart(4, '0')
      const name = FujiPropNames[pid]
      log(`  ${hex}${name ? ' ' + name : ''}`)
    }
    log(`--- ${info.properties.length} properties ---`)

    const props = await camera.scanProperties()
    log('--- Camera Properties ---')
    for (const p of props) logProp(p)
    log(`--- ${props.length} properties ---`)

  } catch (err) {
    log(`Scan error: ${err}`)
  } finally {
    btnScanProps.textContent = 'Inspect Camera Properties'
    btnScanProps.disabled = !camera?.connected
  }
})

qualifyModal = initQualifyModal({
  overlay: qualifyOverlay,
  closeBtn: qualifyCloseBtn,
  statusPillEl: qualifyStatusPill,
  stepperEl: qualifyStepper,
  bodyEl: qualifyBody,
  actionsEl: qualifyActions,
  dialogOverlay,
  getCamera: () => camera,
  getCameraFirmware: () => cameraFirmware,
  connectForQualification: async () => {
    stopHeartbeat()
    stopBatteryRefresh()
    if (camera) {
      await camera.disconnect(true).catch(() => {})
      camera = null
    }
    const next = new FujiCamera(log)
    let result: { ok: true } | { ok: false; error: string }
    try {
      result = await next.connect()
    } catch (err) {
      log(`[qualify-usb] Connection error: ${err}`)
      await next.disconnect(true).catch(() => {})
      updateUI()
      return { ok: false, error: 'other' }
    }
    if (!result.ok) {
      updateUI()
      return result
    }
    camera = next
    try {
      const info = await camera.getDeviceInfo()
      cameraFirmware = info.deviceVersion
    } catch {
      // Non-fatal
    }
    updateUI()
    return { ok: true }
  },
  disconnectForPowerCycle: async () => {
    stopHeartbeat()
    stopBatteryRefresh()
    if (camera) {
      const prev = camera
      camera = null
      await prev.disconnect(false).catch(() => {})
    }
    resetApp()
  },
  syncAfterQualification: async () => {
    if (!camera?.connected) return
    try {
      const scanned = await camera.scanPresets()
      if (scanned.length > 0) {
        store = createStoreFromScan(scanned)
        workingCopies.clear()
        activeId = null
        renderPresetList()
        updatePresetBar()
      }
      if (camera.supportedProperties.has(0xD184)) {
        const iopProp = await camera.readProperty(0xD184)
        if (iopProp && typeof iopProp.value === 'string') {
          cameraIopCode = iopProp.value.trim()
          const iop = parseInt(cameraIopCode, 16)
          if (!Number.isNaN(iop)) {
            cameraIsXP5 = (iop & 0x00ffff00) === 0x00179500
            updateProcessorRanges(cameraIsXP5)
          }
        }
      }
      const info = await camera.getDeviceInfo()
      cameraFirmware = info.deviceVersion
    } catch (err) {
      log(`[qualify-usb] Post-qualification sync warning: ${err}`)
    }
    startHeartbeat()
    startBatteryRefresh()
    updateUI()
  },
  log,
})

btnQualifyUsb.addEventListener('click', () => {
  settingsOverlay.classList.remove('visible')
  qualifyModal.open()
})

function logProp(p: RawProp) {
  const id = '0x' + p.id.toString(16).toUpperCase().padStart(4, '0')
  const hex = Array.from(p.bytes.slice(0, 8)).map(b => b.toString(16).padStart(2, '0')).join(' ')
  if (typeof p.value === 'string') {
    log(`  ${id} ${p.name.padEnd(24)} = "${p.value}"`)
  } else {
    const v = p.value
    const hexVal = v >= 0 ? `0x${v.toString(16).toUpperCase()}` : `-0x${(-v).toString(16).toUpperCase()}`
    log(`  ${id} ${p.name.padEnd(24)} = ${String(v).padStart(6)} ${hexVal.padStart(8)}  [${hex}]`)
  }
}

btnCopyLog.addEventListener('click', () => {
  const text = logEl.innerText
  navigator.clipboard.writeText(text).then(() => {
    btnCopyLog.textContent = 'Copied!'
    setTimeout(() => { btnCopyLog.textContent = 'Copy Log' }, 1500)
  })
})

btnClearLog.addEventListener('click', () => {
  logEl.replaceChildren()
})

// Before/after compare toggle
compareToggle.addEventListener('click', () => setCompareView(!showingOriginal))

// Current file handle — needed for addToRecent
let currentFileHandle: FileSystemFileHandle | null = null

// Folder browsing state
let folderHandle: FileSystemDirectoryHandle | null = null
let folderEntries: Array<{ name: string; handle: FileSystemFileHandle }> = []
let folderIndex = -1

const folderSavedNames = new Set<string>()
const folderSidecars = new Map<string, { ext: string; handle: FileSystemFileHandle }>()
const folderEdits = new Map<string, PresetUIValues>()
let activePhotoName: string | null = null
let copiedSettings: PresetUIValues | null = null
const filmstripThumbCache = new Map<string, string>()

function clearFilmstripThumbs() {
  for (const url of filmstripThumbCache.values()) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
  filmstripThumbCache.clear()
}

function getVisibleFolderIndices(): number[] {
  const indices: number[] = []
  for (let i = 0; i < folderEntries.length; i++) {
    if (matchesCullFilter(getCullForName(folderEntries[i].name), cullFilter)) {
      indices.push(i)
    }
  }
  return indices
}

function stepFolderBy(delta: number) {
  const visible = getVisibleFolderIndices()
  if (visible.length === 0) return
  const pos = visible.indexOf(folderIndex)
  let targetIdx: number | undefined
  if (pos >= 0) {
    targetIdx = visible[pos + delta]
  } else if (delta > 0) {
    targetIdx = visible.find(i => i > folderIndex) ?? visible[0]
  } else {
    for (let i = visible.length - 1; i >= 0; i--) {
      if (visible[i] < folderIndex) { targetIdx = visible[i]; break }
    }
    if (targetIdx === undefined) targetIdx = visible[visible.length - 1]
  }
  if (targetIdx !== undefined) loadFolderIndex(targetIdx)
}

function detachToPhotoEdits() {
  if (activeId && activeId !== store.rafPresetId) {
    activeId = store.rafPresetId ?? null
    renderPresetList()
    updatePresetBar()
  }
}
let filmstripObserver: IntersectionObserver | null = null
const cullMap = loadCullMap()
let cullFilter: CullFilter = 'all'

historyClearHooks.push(() => {
  cullMap.clear()
  folderEdits.clear()
  cullFilter = 'all'
  for (const b of filmstripFiltersEl.querySelectorAll<HTMLButtonElement>('.filmstrip-filter-btn')) {
    b.classList.toggle('active', b.dataset.filter === 'all')
  }
  updateCullBarUI()
})

function getCullForName(fileName: string): CullEntry | undefined {
  if (!folderHandle) return undefined
  return cullMap.get(cullKey(folderHandle.name, fileName))
}

function setCurrentCull(patch: Partial<CullEntry>) {
  if (!folderHandle || folderIndex < 0 || folderIndex >= folderEntries.length) return
  const item = folderEntries[folderIndex]
  const key = cullKey(folderHandle.name, item.name)
  const prev = cullMap.get(key) ?? { flag: null, rating: 0 }
  const next: CullEntry = {
    flag: patch.flag !== undefined ? patch.flag : prev.flag,
    rating: patch.rating !== undefined ? patch.rating : prev.rating,
  }
  if (next.flag === null && next.rating === 0) {
    cullMap.delete(key)
  } else {
    cullMap.set(key, next)
  }
  saveCullMap(cullMap)
  updateCullBarUI()
  renderFilmstrip()
}

function updateCullBarUI() {
  const item = folderIndex >= 0 ? folderEntries[folderIndex] : undefined
  const entry = item ? getCullForName(item.name) : undefined
  btnCullPick.classList.toggle('active-pick', entry?.flag === 'pick')
  btnCullReject.classList.toggle('active-reject', entry?.flag === 'reject')
  const rating = entry?.rating ?? 0
  cullStarsEl.replaceChildren()
  for (let s = 1; s <= 5; s++) {
    const sb = document.createElement('button')
    sb.type = 'button'
    sb.className = 'cull-star-btn' + (s <= rating ? ' lit' : '')
    sb.textContent = '\u2605'
    sb.title = `Set ${s} star${s > 1 ? 's' : ''}`
    sb.addEventListener('click', () => {
      setCurrentCull({ rating: rating === s ? 0 : s })
    })
    cullStarsEl.appendChild(sb)
  }
}

btnCullPick.addEventListener('click', () => {
  const item = folderIndex >= 0 ? folderEntries[folderIndex] : undefined
  const cur = item ? getCullForName(item.name)?.flag : null
  setCurrentCull({ flag: cur === 'pick' ? null : 'pick' })
})

btnCullReject.addEventListener('click', () => {
  const item = folderIndex >= 0 ? folderEntries[folderIndex] : undefined
  const cur = item ? getCullForName(item.name)?.flag : null
  setCurrentCull({ flag: cur === 'reject' ? null : 'reject' })
})

filmstripFiltersEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.filmstrip-filter-btn')
  if (!btn) return
  const f = btn.dataset.filter as CullFilter
  if (f !== 'all' && f !== 'picked' && f !== 'rated3') return
  cullFilter = f
  for (const b of filmstripFiltersEl.querySelectorAll<HTMLButtonElement>('.filmstrip-filter-btn')) {
    b.classList.toggle('active', b === btn)
  }
  renderFilmstrip()
  updateFolderNavUI()
})

filmstripToggle.addEventListener('click', () => {
  filmstripWrap.classList.toggle('collapsed')
})

function renderFilmstrip() {
  if (filmstripObserver) {
    filmstripObserver.disconnect()
    filmstripObserver = null
  }
  filmstripList.replaceChildren()

  const hasFolder = folderHandle !== null && folderEntries.length > 0
  filmstripWrap.hidden = !hasFolder
  if (!hasFolder) return

  filmstripToggle.textContent = `Filmstrip (${folderEntries.length})`

  const obs = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const btn = entry.target as HTMLButtonElement
      const idx = parseInt(btn.dataset.index ?? '-1')
      const item = folderEntries[idx]
      obs.unobserve(btn)
      if (!item) continue
      if (filmstripThumbCache.has(item.name)) continue

      extractRafThumbnail(item.handle).then((url) => {
        if (!url || !folderEntries[idx] || folderEntries[idx].name !== item.name) return
        filmstripThumbCache.set(item.name, url)
        const img = document.createElement('img')
        img.src = url
        img.alt = item.name
        const overlays = Array.from(btn.querySelectorAll('.filmstrip-saved, .filmstrip-cull-badge, .filmstrip-stars'))
        btn.replaceChildren(img, ...overlays)
      })
    }
  }, { root: filmstripList, rootMargin: '160px' })
  filmstripObserver = obs

  let visibleCount = 0
  folderEntries.forEach((item, idx) => {
    const cull = getCullForName(item.name)
    if (!matchesCullFilter(cull, cullFilter)) return
    visibleCount++

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'filmstrip-item'
    if (idx === folderIndex) btn.classList.add('active')
    if (cull?.flag === 'pick') btn.classList.add('cull-pick')
    if (cull?.flag === 'reject') btn.classList.add('cull-reject')
    btn.dataset.index = String(idx)
    btn.title = item.name

    const cached = filmstripThumbCache.get(item.name)
    if (cached) {
      const img = document.createElement('img')
      img.src = cached
      img.alt = item.name
      btn.appendChild(img)
    } else {
      btn.appendChild(el('span', String(idx + 1), 'filmstrip-placeholder'))
      obs.observe(btn)
    }

    if (cull?.flag === 'pick') {
      btn.appendChild(el('span', 'P', 'filmstrip-cull-badge pick'))
    } else if (cull?.flag === 'reject') {
      btn.appendChild(el('span', '\u2715', 'filmstrip-cull-badge reject'))
    }
    if (cull && cull.rating > 0) {
      btn.appendChild(el('span', '\u2605'.repeat(cull.rating), 'filmstrip-stars'))
    }
    if (folderSavedNames.has(item.name)) {
      btn.appendChild(el('span', '\u2713', 'filmstrip-saved'))
    }

    btn.addEventListener('click', () => loadFolderIndex(idx))
    filmstripList.appendChild(btn)
  })
  filmstripToggle.textContent = cullFilter === 'all'
    ? `Filmstrip (${folderEntries.length})`
    : `Filmstrip (${visibleCount}/${folderEntries.length})`
}

function syncFilmstripActive() {
  const buttons = filmstripList.querySelectorAll<HTMLButtonElement>('.filmstrip-item')
  buttons.forEach((btn) => {
    const idx = parseInt(btn.dataset.index ?? '-1')
    const isActive = idx === folderIndex
    btn.classList.toggle('active', isActive)
    if (isActive) btn.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const item = folderEntries[idx]
    const hasSaved = item && folderSavedNames.has(item.name)
    const badge = btn.querySelector('.filmstrip-saved')
    if (hasSaved && !badge) {
      btn.appendChild(el('span', '\u2713', 'filmstrip-saved'))
    }
  })
  updateCullBarUI()
}

function updateFolderNavUI() {
  const hasFolder = folderHandle !== null && folderEntries.length > 0
  // Hide duplicate sidebar folder nav when the bottom filmstrip is active
  folderNavEl.hidden = true
  if (!hasFolder) {
    filmstripWrap.hidden = true
    return
  }
  const visible = getVisibleFolderIndices()
  const pos = visible.indexOf(folderIndex)
  if (cullFilter === 'all') {
    folderCounterEl.textContent = `${folderIndex + 1} / ${folderEntries.length}`
  } else {
    folderCounterEl.textContent = `${pos >= 0 ? pos + 1 : '–'} / ${visible.length}`
  }
  btnFolderFirst.disabled = visible.length === 0 || (pos === 0)
  btnFolderPrev.disabled = visible.length === 0 || (pos === 0)
  btnFolderNext.disabled = visible.length === 0 || (pos >= 0 && pos >= visible.length - 1)
  btnFolderLast.disabled = visible.length === 0 || (pos >= 0 && pos >= visible.length - 1)
  syncFilmstripActive()
  updateSidecarButton()
}

function clearFolderState() {
  folderHandle = null
  folderEntries = []
  folderIndex = -1
  activePhotoName = null
  folderSavedNames.clear()
  folderSidecars.clear()
  folderEdits.clear()
  clearFilmstripThumbs()
  btnLoadSidecar.hidden = true
  renderFilmstrip()
  updateFolderNavUI()
}

function updateSidecarButton() {
  const entry = folderIndex >= 0 ? folderEntries[folderIndex] : undefined
  if (!entry) {
    btnLoadSidecar.hidden = true
    return
  }
  const key = entry.name.replace(/\.raf$/i, '').toUpperCase()
  const sidecar = folderSidecars.get(key)
  if (!sidecar) {
    btnLoadSidecar.hidden = true
    return
  }
  btnLoadSidecar.textContent = `Load X RAW Studio Edit (${sidecar.ext})`
  btnLoadSidecar.hidden = false
}

// Mobile filmstrip overflow menu (Batch Export & X RAW Studio sidecar)
let closeFilmstripMore: (() => void) | null = null
btnFilmstripMore.addEventListener('click', (e) => {
  e.stopPropagation()
  if (closeFilmstripMore) {
    closeFilmstripMore()
    return
  }
  const menu = el('div', undefined, 'filmstrip-more-menu')
  const dismiss = () => {
    menu.remove()
    document.removeEventListener('click', onOutside)
    if (closeFilmstripMore === dismiss) closeFilmstripMore = null
  }
  const onOutside = (ev: MouseEvent) => {
    if (!filmstripMoreAnchor.contains(ev.target as Node)) dismiss()
  }

  const batchItem = el('button', 'Batch Export\u2026')
  batchItem.type = 'button'
  batchItem.addEventListener('click', (ev) => {
    ev.stopPropagation()
    dismiss()
    openBatchModal()
  })
  menu.appendChild(batchItem)

  if (!btnLoadSidecar.hidden) {
    const sidecarItem = el('button', btnLoadSidecar.textContent || 'Load X RAW Studio Edit (.FP2)')
    sidecarItem.type = 'button'
    sidecarItem.addEventListener('click', (ev) => {
      ev.stopPropagation()
      dismiss()
      btnLoadSidecar.click()
    })
    menu.appendChild(sidecarItem)
  }

  filmstripMoreAnchor.appendChild(menu)
  closeFilmstripMore = dismiss
  setTimeout(() => {
    if (closeFilmstripMore === dismiss) document.addEventListener('click', onOutside)
  }, 0)
})

btnLoadSidecar.addEventListener('click', async () => {
  const entry = folderIndex >= 0 ? folderEntries[folderIndex] : undefined
  if (!entry) return
  const key = entry.name.replace(/\.raf$/i, '').toUpperCase()
  const sidecar = folderSidecars.get(key)
  if (!sidecar) return
  try {
    const text = await (await sidecar.handle.getFile()).text()
    const parsed = parseFpXml(text, entry.name.replace(/\.raf$/i, ''))
    if (!parsed) {
      log(`Failed to parse sidecar ${sidecar.handle.name}`)
      return
    }
    detachToPhotoEdits()
    applyToUI(presetBarName.value, parsed.values)
    updateDRConstraints()
    pushHistory(parsed.values)
    checkDirty()
    saveCurrentPhotoEdits()
    schedulePreview()
    log(`Loaded sidecar ${sidecar.handle.name}`)
  } catch (err) {
    log(`Sidecar load error: ${err}`)
  }
})

function saveCurrentPhotoEdits() {
  if (!folderHandle || !activePhotoName) return
  const curVals = getCurrentUIValues()
  if (asShotValues && !valuesChanged(curVals, asShotValues)) {
    folderEdits.delete(activePhotoName)
  } else {
    folderEdits.set(activePhotoName, { ...curVals })
  }
}

async function loadFolderIndex(idx: number) {
  if (!camera || idx < 0 || idx >= folderEntries.length) return
  saveCurrentPhotoEdits()
  const entry = folderEntries[idx]
  try {
    const file = await entry.handle.getFile()
    const data = await file.arrayBuffer()
    if (!isValidRafBuffer(data)) {
      log(`Skipped ${entry.name}: invalid RAF header`)
      return
    }
    folderIndex = idx
    updateFolderNavUI()
    rafFileName = file.name
    currentFileHandle = entry.handle
    rafData = data
    await doLoadRaf(true)
    const savedEdits = folderEdits.get(entry.name)
    if (savedEdits && activePhotoName === entry.name) {
      detachToPhotoEdits()
      applyToUI(presetBarName.value, savedEdits)
      updateDRConstraints()
      pushHistory(savedEdits)
      updateModifiedIndicators()
      schedulePreview()
    }
    updateFolderNavUI()
  } catch (err) {
    log(`Folder load error (${entry.name}): ${err}`)
  }
}

// Copy / Paste Settings shortcuts (Ctrl/Cmd+Shift+C / Ctrl/Cmd+Shift+V)
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return
  if (anyModalOpen() || isEditableTarget(e.target, true)) return
  const k = e.key.toLowerCase()
  if (k === 'c') {
    e.preventDefault()
    copiedSettings = { ...getCurrentUIValues() }
    showToast('Settings copied')
    log('Copied current settings')
  } else if (k === 'v') {
    if (!copiedSettings) return
    e.preventDefault()
    if (folderHandle) detachToPhotoEdits()
    applyToUI(presetBarName.value, copiedSettings)
    updateDRConstraints()
    pushHistory(copiedSettings)
    checkDirty()
    saveCurrentPhotoEdits()
    schedulePreview()
    showToast('Settings pasted')
    log('Pasted settings')
  }
})

async function openFolderHandle(dir: FileSystemDirectoryHandle) {
  if (!camera) return
  const entries: Array<{ name: string; handle: FileSystemFileHandle }> = []
  const sidecars = new Map<string, { ext: string; handle: FileSystemFileHandle }>()
  for await (const handle of dir.values()) {
    if (handle.kind !== 'file') continue
    if (handle.name.startsWith('._')) continue // skip macOS AppleDouble
    if (/\.raf$/i.test(handle.name)) {
      entries.push({ name: handle.name, handle })
    } else if (/\.fp[23]$/i.test(handle.name)) {
      const m = handle.name.match(/(\.fp[23])$/i)!
      const ext = m[1].toUpperCase()
      const base = handle.name.slice(0, -ext.length).toUpperCase()
      // Prefer .FP2 over .FP3 if both exist
      if (!sidecars.has(base) || ext === '.FP2') {
        sidecars.set(base, { ext, handle })
      }
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  if (entries.length === 0) {
    await showDialog('No RAF Files', `No .RAF files were found in "${dir.name}".`, [{ label: 'OK', primary: true }])
    return
  }
  folderHandle = dir
  folderEntries = entries
  folderSavedNames.clear()
  folderSidecars.clear()
  folderEdits.clear()
  for (const [k, v] of sidecars) folderSidecars.set(k, v)
  clearFilmstripThumbs()
  activePhotoName = null
  folderIndex = 0
  recentDetailsEl.open = false
  renderFilmstrip()
  log(`Opened folder "${dir.name}" (${entries.length} RAFs${sidecars.size ? `, ${sidecars.size} sidecars` : ''})`)
  await loadFolderIndex(0)
}

btnOpenFolder.addEventListener('click', async () => {
  if (!camera || typeof window.showDirectoryPicker !== 'function') return
  try {
    const dir = await window.showDirectoryPicker({ mode: 'read' })
    await openFolderHandle(dir)
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    log(`Folder open error: ${err}`)
  }
})

btnFolderFirst.addEventListener('click', () => {
  const vis = getVisibleFolderIndices()
  if (vis.length > 0) loadFolderIndex(vis[0])
})
btnFolderPrev.addEventListener('click', () => stepFolderBy(-1))
btnFolderNext.addEventListener('click', () => stepFolderBy(1))
btnFolderLast.addEventListener('click', () => {
  const vis = getVisibleFolderIndices()
  if (vis.length > 0) loadFolderIndex(vis[vis.length - 1])
})

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || folderEntries.length === 0 || !camera) return
  if (anyModalOpen() || isEditableTarget(e.target)) return
  if (e.key === 'ArrowLeft') {
    e.preventDefault()
    stepFolderBy(-1)
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    stepFolderBy(1)
  }
})

// ==========================================================================
// Batch Convert modal
// ==========================================================================

let batchAbort: AbortController | null = null

function presetValuesToConversionParams(v: Readonly<PresetUIValues>): ConversionParams {
  const isNoColor = NO_COLOR_SIMS.has(v.filmSimulation)
  const isMonoTone = MONOCHROME_TONE_SIMS.has(v.filmSimulation)
  const hasWideDR = v.dRangePriority !== 0
  const params: ConversionParams = {
    filmSimulation: v.filmSimulation || undefined,
    exposureBias: Math.round(v.exposure * 1000),
    sharpness: v.sharpness,
    noiseReduction: v.noiseReduction,
    clarity: v.clarity,
    whiteBalance: v.whiteBalance,
    wbShiftR: v.wbShiftR,
    wbShiftB: v.wbShiftB,
    wbColorTemp: v.whiteBalance === WBMode.ColorTemp ? v.wbColorTemp : undefined,
    grainEffect: v.grainEffect,
    smoothSkinEffect: v.smoothSkin,
    colorChromeEffect: v.colorChrome,
    colorChromeFxBlue: v.colorChromeFxBlue,
    wideDRange: v.dRangePriority,
  }
  if (!hasWideDR) {
    params.highlightTone = v.highlightTone
    params.shadowTone = v.shadowTone
    if (v.dynamicRange) params.dynamicRange = v.dynamicRange
  }
  if (isMonoTone) {
    params.monoWC = v.monoWC
    params.monoMG = v.monoMG
  } else if (!isNoColor) {
    params.color = v.color
  }
  return params
}

function openBatchModal() {
  if (!camera || !folderHandle || folderEntries.length === 0) return
  saveCurrentPhotoEdits()
  batchRecipeSelect.replaceChildren()
  const curOpt = el('option', 'Current Adjustments')
  curOpt.value = '__current__'
  batchRecipeSelect.appendChild(curOpt)

  const perPhotoLabel = folderEdits.size > 0
    ? `Use each photo's edits (${folderEdits.size} edited)`
    : "Use each photo's edits (As Shot fallback)"
  const perPhotoOpt = el('option', perPhotoLabel)
  perPhotoOpt.value = '__per_photo__'
  batchRecipeSelect.appendChild(perPhotoOpt)

  for (let i = 0; i < store.slotCount; i++) {
    const id = store.slotMap[i]
    if (!id) continue
    const opt = el('option', `C${i + 1}: ${displayName(id)}`)
    opt.value = id
    batchRecipeSelect.appendChild(opt)
  }
  for (const p of store.presets.values()) {
    if (p.origin !== 'local') continue
    const opt = el('option', `Local: ${displayName(p.id)}`)
    opt.value = p.id
    batchRecipeSelect.appendChild(opt)
  }

  batchProgressWrap.hidden = true
  batchProgress.value = 0
  batchStatusEl.textContent = ''
  batchStartBtn.disabled = false
  batchCancelBtn.textContent = 'Cancel'
  batchOverlay.classList.add('visible')
}

btnBatchConvert.addEventListener('click', openBatchModal)

function closeBatchModal() {
  if (batchAbort) {
    batchAbort.abort()
    batchStatusEl.textContent = 'Cancelling after current file\u2026'
  } else {
    batchOverlay.classList.remove('visible')
  }
}

wireModalDismiss(batchOverlay, batchCancelBtn, dialogOverlay, closeBatchModal)

batchStartBtn.addEventListener('click', async () => {
  if (!camera || !folderHandle || folderEntries.length === 0 || batchAbort) return
  if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
  const subName = batchSubfolderInput.value.trim().replace(/[\\/]/g, '') || 'FilmKit_Export'
  const conflict = batchConflictSelect.value === 'overwrite' ? 'overwrite' : 'skip'

  const renderOverrides = getRenderProfileOverrides()
  let baseParams: ConversionParams
  let resolveParams: ((entry: { name: string }) => ConversionParams) | undefined
  if (batchRecipeSelect.value === '__per_photo__') {
    baseParams = {}
    resolveParams = (entry) => {
      const ed = folderEdits.get(entry.name)
      return ed ? { ...presetValuesToConversionParams(ed), ...renderOverrides } : renderOverrides
    }
  } else if (batchRecipeSelect.value === '__current__') {
    baseParams = getSettings()
  } else {
    const id = batchRecipeSelect.value
    const wc = workingCopies.get(id)
    const p = store.presets.get(id)
    const vals = wc?.values ?? p?.values
    baseParams = vals ? presetValuesToConversionParams(vals) : getSettings()
  }
  const renderParams: ConversionParams = { ...baseParams, ...renderOverrides }

  const scope = (batchScopeSelect.value as CullFilter) || 'all'
  const targetEntries = folderEntries.filter(e => matchesCullFilter(getCullForName(e.name), scope))
  if (targetEntries.length === 0) {
    await showDialog('No Matching Photos', 'No photos in this folder match the selected batch scope.', [{ label: 'OK', primary: true }])
    return
  }

  if ((await folderHandle.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    const perm = await folderHandle.requestPermission({ mode: 'readwrite' })
    if (perm !== 'granted') return
  }

  batchAbort = new AbortController()
  batchStartBtn.disabled = true
  batchProgressWrap.hidden = false
  batchProgress.max = targetEntries.length
  batchProgress.value = 0
  stopHeartbeat()

  try {
    const targetDir = await folderHandle.getDirectoryHandle(subName, { create: true })
    const res = await runBatchConvert({
      camera,
      entries: targetEntries,
      targetDir,
      renderParams,
      resolveParams,
      conflict,
      signal: batchAbort.signal,
      onProgress: ({ index, total, currentName, etaSec }) => {
        batchProgress.value = index
        const eta = etaSec !== null && etaSec > 0
          ? ` · ~${Math.floor(etaSec / 60)}m ${etaSec % 60}s left`
          : ''
        batchStatusEl.textContent = currentName
          ? `${index + 1} / ${total} · ${currentName}${eta}`
          : `${total} / ${total}`
      },
      onFileSaved: (name) => {
        folderSavedNames.add(name)
        syncFilmstripActive()
      },
      log,
    })

    batchOverlay.classList.remove('visible')
    const msg = `${res.cancelled ? 'Batch cancelled. ' : ''}`
      + `Converted: ${res.succeeded}, Skipped: ${res.skipped}, Failed: ${res.failed.length}`
      + ` (saved to "${subName}/").`
    await showDialog('Batch Complete', msg, [{ label: 'OK', primary: true }])

    // Re-sync camera's in-memory RAF with the photo currently shown in the UI without clobbering edits
    if (res.uploadedAny && camera?.connected) {
      if (rafData) {
        const jpeg = await camera.loadRaf(
          rafData,
          getPreviewConvertOptions(),
          (base) => patchProfile(base, { ...getSettings(), ...getPreviewProfileOverrides() }),
        )
        showResult(jpeg)
      } else if (folderIndex >= 0 && folderIndex < folderEntries.length) {
        await loadFolderIndex(folderIndex)
      }
    }
  } catch (err) {
    batchOverlay.classList.remove('visible')
    await showDialog('Batch Error', String(err), [{ label: 'OK', primary: true }])
  } finally {
    batchAbort = null
    batchStartBtn.disabled = false
    if (camera?.connected) startHeartbeat()
  }
})

/** Pick a RAF file using File System Access API, falling back to <input type="file"> on mobile/Firefox. */
async function pickRafFile(): Promise<{ file: File; handle: FileSystemFileHandle | null } | null> {
  if (typeof window.showOpenFilePicker === 'function') {
    const [handle] = await window.showOpenFilePicker({
      types: [{
        description: 'Fuji RAW files',
        accept: { 'image/x-fuji-raf': ['.raf', '.RAF'] },
      }],
    })
    return { file: await handle.getFile(), handle }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.raf,.RAF'
    input.addEventListener('change', () => {
      const file = input.files?.[0] ?? null
      resolve(file ? { file, handle: null } : null)
    })
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

async function openRafFile(file: File, handle: FileSystemFileHandle | null) {
  if (!camera) return
  const data = await file.arrayBuffer()
  if (!isValidRafBuffer(data)) {
    log(`Warning: "${file.name}" is not a valid Fujifilm RAF file`)
    return
  }

  clearFolderState()
  rafFileName = file.name
  currentFileHandle = handle
  log(`Selected: ${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)`)

  rafData = data
  await doLoadRaf()
}

btnSelectRaf.addEventListener('click', async () => {
  try {
    const picked = await pickRafFile()
    if (!picked) return
    await openRafFile(picked.file, picked.handle)
  } catch (err) {
    // User cancelled the picker — not an error
    if (err instanceof DOMException && err.name === 'AbortError') return
    log(`File open error: ${err}`)
  }
})

// Window-wide Drag-and-Drop (.RAF, folder, .filmkit / .FP1-.FP3 / backup JSON)
const dropOverlay = $('drop-overlay')
let dropDepth = 0

function isExternalFileDrag(e: DragEvent): boolean {
  return Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files'))
}

window.addEventListener('dragenter', (e) => {
  if (!isExternalFileDrag(e) || batchAbort || loadingOverlay.classList.contains('visible')) return
  e.preventDefault()
  dropDepth++
  dropOverlay.classList.add('visible')
})

window.addEventListener('dragover', (e) => {
  if (!isExternalFileDrag(e) || batchAbort || loadingOverlay.classList.contains('visible')) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
})

window.addEventListener('dragleave', (e) => {
  if (!isExternalFileDrag(e)) return
  dropDepth = Math.max(0, dropDepth - 1)
  if (dropDepth === 0) dropOverlay.classList.remove('visible')
})

window.addEventListener('drop', async (e) => {
  if (!isExternalFileDrag(e)) return
  e.preventDefault()
  dropDepth = 0
  dropOverlay.classList.remove('visible')
  if (batchAbort || loadingOverlay.classList.contains('visible')) return

  const dt = e.dataTransfer
  if (!dt) return

  // Synchronously snapshot dt.files and handle promises before any await (DataTransfer locks after dispatch)
  const files = Array.from(dt.files ?? [])
  const items = Array.from(dt.items ?? [])
  const handlePromises = items.map((item) => {
    if (item.kind === 'file' && typeof item.getAsFileSystemHandle === 'function') {
      return Promise.resolve(item.getAsFileSystemHandle()).catch(() => null)
    }
    return Promise.resolve(null)
  })
  const handles = (await Promise.all(handlePromises)).filter(
    (h): h is FileSystemFileHandle | FileSystemDirectoryHandle => h !== null,
  )

  const dirHandle = handles.find((h): h is FileSystemDirectoryHandle => h.kind === 'directory')
  if (dirHandle) {
    if (!camera?.connected) {
      await showDialog('Camera Not Connected', 'Connect your camera before opening a RAF folder.', [{ label: 'OK', primary: true }])
      return
    }
    await openFolderHandle(dirHandle)
    return
  }

  if (files.length === 0) return

  const rafIdx = files.findIndex(f => /\.raf$/i.test(f.name))
  if (rafIdx >= 0) {
    if (!camera?.connected) {
      await showDialog('Camera Not Connected', 'Connect your camera before opening a RAF file.', [{ label: 'OK', primary: true }])
      return
    }
    const targetName = files[rafIdx].name
    const fileHandle = handles.find(
      (h): h is FileSystemFileHandle => h.kind === 'file' && h.name === targetName,
    ) ?? null
    await openRafFile(files[rafIdx], fileHandle)
    return
  }

  const presetFiles = files.filter(f => /\.(filmkit|json|fp[123])$/i.test(f.name))
  if (presetFiles.length > 0) {
    await importPresetFiles(presetFiles)
  }
})

// Preview button — manual trigger when auto-preview is off
btnRender.addEventListener('click', () => doPreview(true))

// Render & Download button — on-demand full-resolution render in chosen format/quality
btnFullRender.addEventListener('click', () => doFullRender())

// Auto-render toggle — show/hide render bar
autoRenderCheckbox.addEventListener('change', () => {
  savePrefs()
  updateUI()
  // If just enabled and RAF is loaded, trigger a render
  if (autoRenderCheckbox.checked && camera?.rafLoaded) {
    schedulePreview()
  }
})

// ==========================================================================
// Init
// ==========================================================================

declare const __APP_VERSION__: string
$('brand-version').textContent = `v${__APP_VERSION__}`

updateUI()
renderPresetList()
updatePresetBar()

// Load recent files from IndexedDB (async) then render
loadRecentFromStorage().then(files => {
  recentFiles = files
  renderRecentFiles()
})

// Import recipe from standardized URL hash (#recipe=<encoded>&... or legacy #preset= / #recipe.)
function importFromUrlHash() {
  const hash = location.hash
  if (!hash || hash === '#') return

  const decoded = parseRecipeUrlHash(hash)
  if (!decoded) return

  // Clean URL
  history.replaceState(null, '', location.pathname + location.search)

  const safeName = sanitizePresetName(decoded.name)
  const res = recipeLibrary.addFromUrl(safeName, decoded.values)

  // Apply as unslotted preview so user can immediately see it
  activeId = null
  tryingRecipeName = res.recipe.name
  applyToUI(res.recipe.name, res.recipe.values)
  updateDRConstraints()
  renderPresetList()
  updatePresetBar()
  pushHistory(getCurrentUIValues())
  schedulePreview()

  if (res.duplicate) {
    log(`"${res.recipe.name}" is already in Recipe Library`)
    showToast(`"${res.recipe.name}" is already in Recipe Library`)
  } else {
    log(`Added "${res.recipe.name}" to Recipe Library`)
    showToast(`Added "${res.recipe.name}" to Recipe Library`)
  }
}
importFromUrlHash()
window.addEventListener('hashchange', importFromUrlHash)

log('FilmKit Studio ready. Connect your camera to begin.')

// ==========================================================================
// Mobile tab switching
// ==========================================================================

const mobileTabs = document.getElementById('mobile-tabs')

mobileTabs?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-panel]')
  if (!btn) return
  const panel = btn.dataset.panel!
  appEl.dataset.panel = panel
  mobileTabs.querySelectorAll('.mobile-tab').forEach(t => t.classList.remove('active'))
  btn.classList.add('active')

  // Auto-render when switching to Preview with pending changes
  if (panel === 'preview' && mobilePreviewDirty) {
    mobilePreviewDirty = false
    doPreview()
  }
})

// ==========================================================================
// PWA Service Worker registration & non-intrusive update banner
// ==========================================================================

initPwaUpdater({
  bannerEl: $('sw-update-banner'),
  reloadBtn: $<HTMLButtonElement>('sw-update-reload'),
  dismissBtn: $<HTMLButtonElement>('sw-update-dismiss'),
  hasUnsavedChanges: () => isAnythingDirty(store, workingCopies),
  showDialog,
  log,
})
