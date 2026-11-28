import { FujiCamera, CancelledError, type ConvertOptions, type RawProp } from './ptp/session.ts'
import type { CameraBackend } from './ptp/backend.ts'
import { USBTransport } from './ptp/transport.ts'
import { FujiPropNames } from './ptp/constants.ts'
import {
  FilmSimLabels,
  NO_COLOR_SIMS,
  MONOCHROME_TONE_SIMS,
  WBMode, WBModeLabels,
  WB_KELVIN_PRESETS, nearestKelvinIndex,
  evThirdStepToMillistops,
  DynRangeLabels,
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
import { buildRecipeShareHash, parseRecipeUrlHash } from './preset-url.ts'
import { PreviewCache } from './util/preview-cache.ts'
import { parseJpegExif, formatExifSummary, type ExifSummary } from './util/exif.ts'
import {
  renderRecipeCard,
  type RecipeCardBorder,
  type RecipeCardOptions,
  type RecipeCardTheme,
} from './export/recipe-card.ts'
import { extractRafThumbnail, isValidRafBuffer } from './util/raf-thumb.ts'
import {
  buildBackupFromStore,
  deleteBackupSnapshot,
  loadBackups,
  parseBackupJson,
  saveBackupSnapshot,
  type FilmKitBackup,
} from './backup-store.ts'
import { RECIPE_CATALOG, type CuratedRecipe, type RecipeTag } from './recipes/catalog.ts'
import {
  addCustomRecipe,
  deleteCustomRecipe,
  loadCustomLibrary,
  renameCustomRecipe,
  saveCustomLibrary,
  updateCustomRecipeValues,
  type CustomRecipe,
} from './recipes/custom-library.ts'
import { runBatchConvert } from './batch.ts'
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

// Left sidebar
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
const recentFilesEl = $('recent-files')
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
const btnSnapshotBackup = $<HTMLButtonElement>('btn-snapshot-backup')
const btnExportBackup = $<HTMLButtonElement>('btn-export-backup')
const btnImportBackup = $<HTMLButtonElement>('btn-import-backup')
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
const btnRevertPreset = $<HTMLButtonElement>('btn-revert-preset')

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
const canvasEmptyText = $('canvas-empty-text')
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
// Dialog
// ==========================================================================

interface DialogButton {
  label: string
  primary?: boolean
}

/** Build a DocumentFragment from plain strings and DOM Nodes (XSS-safe). */
function dialogNodes(...parts: Array<string | Node>): DocumentFragment {
  const frag = document.createDocumentFragment()
  for (const p of parts) {
    frag.appendChild(typeof p === 'string' ? document.createTextNode(p) : p)
  }
  return frag
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

let dialogQueue: Promise<unknown> = Promise.resolve()

/**
 * Show a reusable modal dialog (serialized via queue so concurrent dialogs never clobber).
 * Returns the index of the button clicked.
 */
function showDialog(title: string, message: string | Node, buttons: DialogButton[]): Promise<number> {
  const next = dialogQueue.then(() => new Promise<number>((resolve) => {
    dialogTitle.textContent = title
    if (message instanceof Node) {
      dialogMessage.replaceChildren(message)
    } else {
      dialogMessage.textContent = message
    }
    dialogActions.replaceChildren()

    let settled = false
    const finish = (index: number) => {
      if (settled) return
      settled = true
      document.removeEventListener('keydown', onKey)
      dialogOverlay.classList.remove('visible')
      resolve(index)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dialogOverlay.classList.contains('visible')) {
        e.preventDefault()
        finish(0)
      }
    }

    buttons.forEach((btn, i) => {
      const btnEl = document.createElement('button')
      btnEl.textContent = btn.label
      if (btn.primary) btnEl.classList.add('primary')
      btnEl.addEventListener('click', () => finish(i))
      dialogActions.appendChild(btnEl)
    })
    document.addEventListener('keydown', onKey)
    dialogOverlay.classList.add('visible')
  }))
  dialogQueue = next.catch(() => {})
  return next
}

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

function updateUI() {
  const connected = camera?.connected ?? false
  const rafReady = camera?.rafLoaded ?? false

  statusEl.className = `camera-status-dot ${connected ? 'on' : 'off'}`
  statusEl.title = connected ? 'Connected' : 'Disconnected'
  cameraNameEl.textContent = connected ? camera!.modelName : 'No camera connected'
  cameraNameEl.classList.toggle('offline', !connected)
  if (!connected) cameraBatteryEl.hidden = true

  btnConnect.disabled = connected || !USBTransport.isSupported()
  btnDisconnect.disabled = !connected
  btnScanProps.disabled = !connected
  btnSelectRaf.disabled = !connected
  btnOpenFolder.hidden = typeof window.showDirectoryPicker !== 'function'
  btnOpenFolder.disabled = !connected

  // Show preview button when RAF is loaded and auto-preview is off;
  // always show on-demand full render button when RAF is loaded.
  btnRender.hidden = !rafReady || autoRenderCheckbox.checked
  btnFullRender.hidden = !rafReady

  // Canvas empty state text
  canvasEmptyText.textContent = connected ? 'Load a RAF file to preview' : 'Connect to camera to begin'
}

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
  btnPinA.textContent = 'Pin A'
  compareOriginal.textContent = 'Original'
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
  const rawBase = rafFileName ? rafFileName.replace(/\.raf$/i, '') : 'Converted'
  splitLabelRight.textContent = pinnedABlobUrl ? `B: ${rawBase}` : 'Converted'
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

function downloadBlob(blob: Blob, filename: string, revokeMs = 1000) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), revokeMs)
}

/** Returns true when keyboard event originated inside an editable text control. */
function isEditableTarget(target: EventTarget | null, allowRange = false): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true
  if (target.tagName === 'INPUT') {
    return allowRange ? (target as HTMLInputElement).type !== 'range' : true
  }
  return target.isContentEditable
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

/** Wire backdrop click, close button, and Escape key to close a modal overlay. */
function wireModalDismiss(overlay: HTMLElement, closeBtn: HTMLElement, onClose: () => void) {
  closeBtn.addEventListener('click', onClose)
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) onClose()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('visible') && !dialogOverlay.classList.contains('visible')) {
      onClose()
    }
  })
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
  const token = beginRenderStatus('Updating Original...')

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
  pinnedALabel = getDefaultRecipeCardName() || 'Recipe A'
  btnPinA.classList.add('active')
  btnPinA.textContent = 'Pinned A'
  compareOriginal.textContent = 'Pinned A'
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

// Live RGB + Luma histogram drawn from the displayed preview image
const histScratch = document.createElement('canvas')
function drawHistogram() {
  if (!resultImg.naturalWidth || !resultImg.naturalHeight) return
  histogramSection.hidden = false
  const sw = Math.min(256, resultImg.naturalWidth)
  const sh = Math.max(1, Math.round(resultImg.naturalHeight * (sw / resultImg.naturalWidth)))
  histScratch.width = sw
  histScratch.height = sh
  const sctx = histScratch.getContext('2d', { willReadFrequently: true })
  if (!sctx) return
  sctx.drawImage(resultImg, 0, 0, sw, sh)
  const data = sctx.getImageData(0, 0, sw, sh).data

  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const l = new Uint32Array(256)
  for (let i = 0; i < data.length; i += 4) {
    const rv = data[i], gv = data[i + 1], bv = data[i + 2]
    r[rv]++
    g[gv]++
    b[bv]++
    l[Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv)]++
  }

  // Normalize excluding extreme 0/255 clipping bins so spikes don't flatten the curve
  let peak = 1
  for (let i = 2; i < 254; i++) {
    if (r[i] > peak) peak = r[i]
    if (g[i] > peak) peak = g[i]
    if (b[i] > peak) peak = b[i]
    if (l[i] > peak) peak = l[i]
  }

  const ctx = histogramCanvas.getContext('2d')!
  const w = histogramCanvas.width
  const h = histogramCanvas.height
  ctx.clearRect(0, 0, w, h)
  ctx.globalCompositeOperation = 'screen'

  const drawChannel = (bins: Uint32Array, fill: string) => {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let i = 0; i < 256; i++) {
      const y = h - Math.min(1, bins[i] / peak) * (h - 2)
      ctx.lineTo(i, y)
    }
    ctx.lineTo(w, h)
    ctx.closePath()
    ctx.fill()
  }

  drawChannel(r, 'rgba(220, 70, 70, 0.45)')
  drawChannel(g, 'rgba(70, 200, 90, 0.45)')
  drawChannel(b, 'rgba(75, 130, 230, 0.45)')
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = 'rgba(235, 235, 240, 0.65)'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let i = 0; i < 256; i++) {
    const y = h - Math.min(1, l[i] / peak) * (h - 2)
    if (i === 0) ctx.moveTo(i, y)
    else ctx.lineTo(i, y)
  }
  ctx.stroke()
}

// Highlight/Shadow Clipping Zebra overlay (J key)
const DEFAULT_ZEBRA_HI = '#ff3b30'
const DEFAULT_ZEBRA_LO = '#3b82f6'
let zebraEnabled = false

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return fallback
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

function drawZebraOverlay() {
  if (!zebraEnabled || !resultImg.naturalWidth || !resultImg.naturalHeight) {
    zebraCanvas.hidden = true
    const zctx = zebraCanvas.getContext('2d')
    if (zctx) zctx.clearRect(0, 0, zebraCanvas.width, zebraCanvas.height)
    return
  }
  const sw = Math.min(512, resultImg.naturalWidth)
  const sh = Math.max(1, Math.round(resultImg.naturalHeight * (sw / resultImg.naturalWidth)))
  zebraCanvas.width = sw
  zebraCanvas.height = sh
  const zctx = zebraCanvas.getContext('2d', { willReadFrequently: true })
  if (!zctx) return

  zctx.drawImage(resultImg, 0, 0, sw, sh)
  const imgData = zctx.getImageData(0, 0, sw, sh)
  const d = imgData.data
  const [hr, hg, hb] = parseHexRgb(zebraHiColorInput.value, [255, 59, 48])
  const [lr, lg, lb] = parseHexRgb(zebraLoColorInput.value, [59, 130, 246])

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4
      const rv = d[i], gv = d[i + 1], bv = d[i + 2]
      const stripe = ((x + y) % 6) < 3
      if (rv >= 253 && gv >= 253 && bv >= 253) {
        d[i] = hr; d[i + 1] = hg; d[i + 2] = hb; d[i + 3] = stripe ? 215 : 95
      } else if (rv <= 2 && gv <= 2 && bv <= 2) {
        d[i] = lr; d[i + 1] = lg; d[i + 2] = lb; d[i + 3] = stripe ? 215 : 95
      } else {
        d[i + 3] = 0
      }
    }
  }
  zctx.putImageData(imgData, 0, 0)
  zebraCanvas.hidden = false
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
    await showDialog('File Unavailable', `"${f.name}" has no stored file handle. Removing from recent files.`, [{ label: 'OK', primary: true }])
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

  showLoading(`Loading ${fileName}...`)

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
}

function updateOutputSummaryPill() {
  const fmt = parseInt(outputFormatSelect.value) || FileType.JPEG
  const size = parseInt(outputSizeSelect.value) || ImageSize.L_3x2
  const qual = parseInt(outputQualitySelect.value) || ImageQuality.Fine
  const isTiff = fmt === FileType.TIFF8 || fmt === FileType.TIFF16
  const fmtLabel = FileTypeLabels[fmt] ?? 'JPEG'
  const sizeLabel = ImageSizeLabels[size] ?? 'L 3:2'
  const parts = isTiff
    ? [fmtLabel, sizeLabel]
    : [fmtLabel, sizeLabel, ImageQualityLabels[qual] ?? 'Fine']
  outputSummaryPill.textContent = parts.join(' · ')
}

function setSelectIfValid(select: HTMLSelectElement, val: unknown) {
  if (val === undefined || val === null) return
  const s = String(val)
  if (Array.from(select.options).some(o => o.value === s)) {
    select.value = s
  }
}

function loadPrefs() {
  outputFormatSelect.value = String(FileType.JPEG)
  outputSizeSelect.value = String(ImageSize.L_3x2)
  outputQualitySelect.value = String(ImageQuality.Fine)
  outputColorSpaceSelect.value = String(ColorSpace.sRGB)
  zebraHiColorInput.value = DEFAULT_ZEBRA_HI
  zebraLoColorInput.value = DEFAULT_ZEBRA_LO
  zebraEnabled = false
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
    }
  } catch {
    // Ignore malformed storage
  }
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
    hasPresets ? 'Presets' : null,
    hasRawConv ? 'RAW Conv' : null,
  ].filter(Boolean).join(', ') || 'Basic'
  const proc = cameraIsXP5 === null
    ? (cameraIopCode || 'Unknown')
    : `${cameraIsXP5 ? 'X-Processor 5' : 'Pre-XP5'}${cameraIopCode ? ` (${cameraIopCode})` : ''}`
  return [
    ['Model', camera.modelName || 'Unknown'],
    ['Firmware', cameraFirmware || 'Unknown'],
    ['Processor', proc],
    ['Battery', cameraBatteryPct !== null ? `${cameraBatteryPct}%` : 'N/A'],
    ['Capabilities', `${caps} (${camera.supportedProperties.size} props)`],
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
    'Clear recent files, preview cache, filmstrip thumbnails, culling flags, and per-photo edits? Your Local Presets and Camera Backups will be preserved.',
    [{ label: 'Cancel' }, { label: 'Clear', primary: true }],
  )
  if (choice !== 1) return
  await clearAllRecent()
  previewCache.clear(resultBlobUrl)
  clearFilmstripThumbs()
  try { localStorage.removeItem('filmkit:cull') } catch { /* ignore */ }
  for (const hook of historyClearHooks) hook()
  renderFilmstrip()
  log('Cleared history, culling flags, and preview cache')
})

btnClearCustomRecipes.addEventListener('click', async () => {
  if (customLibrary.length === 0) {
    await showDialog('Custom Recipes', 'Your Custom Recipe Library is already empty.', [{ label: 'OK', primary: true }])
    return
  }
  const choice = await showDialog(
    'Clear Custom Recipes',
    `Remove all ${customLibrary.length} custom recipe(s) from the Recipe Library? Built-in recipes, Local Presets, and Camera Backups will be preserved.`,
    [{ label: 'Cancel' }, { label: 'Clear', primary: true }],
  )
  if (choice !== 1) return
  customLibrary = []
  saveCustomLibrary(customLibrary)
  renderRecipeGrid()
  log('Cleared Custom Recipe Library')
})

btnResetSettings.addEventListener('click', async () => {
  const choice = await showDialog(
    'Reset Settings',
    'Reset all preview, render output, and overlay settings back to defaults?',
    [{ label: 'Cancel' }, { label: 'Reset', primary: true }],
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
  log('Settings reset to defaults')
})

// Settings modal open/close
function openSettingsModal() {
  renderBackupList()
  renderDiagnostics()
  settingsOverlay.classList.add('visible')
}

async function restoreBackup(backup: FilmKitBackup) {
  let addedLocals = 0
  for (const lp of backup.localPresets) {
    if (!hasLocalDuplicate(store, lp.name, lp.values, workingCopies)) {
      addLocalPreset(store, lp.name, lp.values)
      addedLocals++
    }
  }
  if (addedLocals > 0) flushSaveLocal()

  let stagedSlots = 0
  const hasSlots = backup.slots.some(Boolean)
  if (hasSlots && store.slotCount > 0) {
    const choice = await showDialog(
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
      if (activeId && workingCopies.has(activeId)) {
        const wc = workingCopies.get(activeId)!
        applyToUI(wc.name, wc.values)
      }
    }
  }

  renderPresetList()
  updatePresetBar()
  log(`Restored backup "${backup.name}": ${addedLocals} local(s) added, ${stagedSlots} slot(s) staged`)
  await showDialog(
    'Backup Restored',
    `Added ${addedLocals} local preset(s)` + (stagedSlots ? ` and staged ${stagedSlots} camera slot(s) for review.` : '.'),
    [{ label: 'OK', primary: true }],
  )
}

function renderBackupList() {
  backupListEl.replaceChildren()
  const backups = loadBackups()
  if (backups.length === 0) {
    backupListEl.appendChild(el('div', 'No snapshots saved in this browser yet.', 'backup-empty'))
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
    restoreBtn.addEventListener('click', () => { closeSettingsModal(); restoreBackup(bk) })
    row.appendChild(restoreBtn)

    const delBtn = el('button', '\u00d7', 'log-btn')
    delBtn.title = 'Delete snapshot'
    delBtn.addEventListener('click', () => {
      deleteBackupSnapshot(bk.id)
      renderBackupList()
    })
    row.appendChild(delBtn)
    backupListEl.appendChild(row)
  }
}

btnSnapshotBackup.addEventListener('click', () => {
  const bk = buildBackupFromStore(store, workingCopies, camera?.modelName)
  saveBackupSnapshot(bk)
  renderBackupList()
  log(`Saved browser snapshot: "${bk.name}"`)
})

btnExportBackup.addEventListener('click', () => {
  const bk = buildBackupFromStore(store, workingCopies, camera?.modelName)
  const safe = (bk.cameraModel || 'filmkit').replace(/[^a-zA-Z0-9_\-]/g, '_')
  downloadJsonFile(`${safe}_backup_${bk.createdAt.slice(0, 10)}.filmkit-backup.json`, bk)
  log(`Exported full backup: "${bk.name}"`)
})

btnImportBackup.addEventListener('click', () => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json,.filmkit-backup.json'
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    if (!file) return
    try {
      const parsed = parseBackupJson(JSON.parse(await file.text()))
      if (!parsed) {
        await showDialog('Invalid Backup', 'File is not a valid FilmKit backup (.filmkit-backup.json).', [{ label: 'OK', primary: true }])
        return
      }
      closeSettingsModal()
      await restoreBackup(parsed)
    } catch {
      await showDialog('Invalid Backup', 'Failed to parse backup JSON file.', [{ label: 'OK', primary: true }])
    }
  })
  input.click()
})
function closeSettingsModal() {
  settingsOverlay.classList.remove('visible')
}
btnSettings.addEventListener('click', openSettingsModal)
outputSummaryPill.addEventListener('click', openSettingsModal)
function getDefaultRecipeCardName(): string {
  if (!activeId) return tryingRecipeName ?? ''
  const activePreset = store.presets.get(activeId)
  // Do not default Recipe Name to the auto-created RAF filename
  if (activePreset && activePreset.origin === 'raf') return ''
  const raw = presetBarName.value.trim()
  if (!raw || (rafFileName && raw === rafFileName)) return ''
  return raw
}

function getRecipeCardOptions(): RecipeCardOptions {
  return {
    theme: (cardThemeSelect.value as RecipeCardTheme) || 'light',
    border: (cardBorderSelect.value as RecipeCardBorder) || 'polaroid',
    font: cardFontSelect.value || 'auto',
    caption: cardCaptionInput.value,
    values: getCurrentUIValues(),
    exif: lastParsedExif,
    showFilmSim: cardShowSim.checked,
    showSettings: cardShowSettings.checked,
    showExif: cardShowExif.checked,
    showCameraLens: cardShowCamera.checked,
  }
}

function updateRecipeCardPreview() {
  if (!recipeCardOverlay.classList.contains('visible')) return
  renderRecipeCard(recipeCardCanvas, resultImg, getRecipeCardOptions(), 900)
}

function openRecipeCardModal() {
  if (!resultBlobUrl || !resultImg.naturalWidth) return
  cardCaptionInput.value = rafFileName ? rafFileName.replace(/\.raf$/i, '') : ''
  recipeCardOverlay.classList.add('visible')
  updateRecipeCardPreview()
}

function closeRecipeCardModal() {
  recipeCardOverlay.classList.remove('visible')
}

btnRecipeCard.addEventListener('click', openRecipeCardModal)
wireModalDismiss(recipeCardOverlay, recipeCardClose, closeRecipeCardModal)

for (const ctrl of [cardThemeSelect, cardBorderSelect, cardFontSelect, cardShowSim, cardShowSettings, cardShowExif, cardShowCamera]) {
  ctrl.addEventListener('change', updateRecipeCardPreview)
}
cardCaptionInput.addEventListener('input', updateRecipeCardPreview)

type LocalFontEntry = { family: string }
type QueryLocalFontsFn = () => Promise<LocalFontEntry[]>

if (typeof (window as unknown as { queryLocalFonts?: QueryLocalFontsFn }).queryLocalFonts !== 'function') {
  cardLoadFontsBtn.hidden = true
}

let localFontsLoaded = false
cardLoadFontsBtn.addEventListener('click', async () => {
  const query = (window as unknown as { queryLocalFonts?: QueryLocalFontsFn }).queryLocalFonts
  if (typeof query !== 'function') return
  cardLoadFontsBtn.disabled = true
  try {
    const fonts = await query()
    const families = Array.from(new Set(fonts.map(f => f.family).filter(Boolean))).sort((a, b) => a.localeCompare(b))
    if (families.length === 0) {
      showToast('No local fonts found')
      return
    }
    const existingGroup = cardFontSelect.querySelector('optgroup[data-local="1"]')
    if (existingGroup) existingGroup.remove()
    const group = document.createElement('optgroup')
    group.label = 'Local Fonts'
    group.dataset.local = '1'
    for (const fam of families) {
      const opt = document.createElement('option')
      opt.value = fam
      opt.textContent = fam
      group.appendChild(opt)
    }
    cardFontSelect.appendChild(group)
    localFontsLoaded = true
    cardLoadFontsBtn.textContent = `Local (${families.length})`
    showToast(`Loaded ${families.length} local fonts`)
  } catch (err) {
    log(`Local font access failed: ${err}`)
    showToast('Local font permission denied')
  } finally {
    cardLoadFontsBtn.disabled = localFontsLoaded
  }
})

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = (err) => { URL.revokeObjectURL(url); reject(err) }
    img.src = url
  })
}

cardDownloadBtn.addEventListener('click', async () => {
  if (!resultImg.naturalWidth) return
  const prevLabel = cardDownloadBtn.textContent
  cardDownloadBtn.disabled = true
  try {
    let sourceImg = resultImg
    const fmt = parseInt(outputFormatSelect.value) || FileType.JPEG
    const isJpegFmt = fmt === FileType.JPEG
    const effectiveQuality = isJpegFmt
      ? (parseInt(outputQualitySelect.value) || ImageQuality.Fine)
      : ImageQuality.Fine
    // Render full-resolution JPEG on-camera at the user's Render Size / Quality / ColorSpace
    if (camera?.connected && camera.rafLoaded) {
      const jpegOverrides: Partial<ConversionParams> = {
        fileType: FileType.JPEG,
        imageSize: parseInt(outputSizeSelect.value) || ImageSize.L_3x2,
        imageQuality: effectiveQuality,
        colorSpace: parseInt(outputColorSpaceSelect.value) || ColorSpace.sRGB,
      }
      cardDownloadBtn.textContent = 'Rendering full-res...'
      const fullBytes = await camera.reconvert(
        (base) => patchProfile(base, { ...getSettings(), ...jpegOverrides }),
        { fullResolution: true, thumbnail: false, timeoutMs: 60_000, cancellable: false },
      )
      const fullBlob = new Blob([fullBytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })
      sourceImg = await loadImageFromBlob(fullBlob)
    }

    // Match Fuji's high in-camera JPEG retention (0.985 for Fine, 0.94 for Normal)
    const canvasQuality = effectiveQuality === ImageQuality.Normal ? 0.94 : 0.985
    const opts = getRecipeCardOptions()
    const renderCardBlob = (maxW: number) => new Promise<Blob | null>((resolve) => {
      const outCanvas = document.createElement('canvas')
      renderRecipeCard(outCanvas, sourceImg, opts, maxW)
      outCanvas.toBlob((blob) => resolve(blob), 'image/jpeg', canvasQuality)
    })
    let blob = await renderCardBlob(Number.POSITIVE_INFINITY)
    if (!blob) {
      // Fallback for mobile / low-RAM canvas size limits
      blob = await renderCardBlob(3840)
    }
    if (blob) {
      const base = (rafFileName || 'photo').replace(/\.raf$/i, '')
      downloadBlob(blob, `${base}-card.jpg`)
      showToast('Card downloaded')
    } else {
      showToast('Card render failed')
    }
  } catch (err) {
    log(`Card render error: ${err}`)
    showToast('Card render failed')
  } finally {
    cardDownloadBtn.textContent = prevLabel
    cardDownloadBtn.disabled = false
  }
})

function openShortcutsModal() {
  shortcutsOverlay.classList.add('visible')
}
function closeShortcutsModal() {
  shortcutsOverlay.classList.remove('visible')
}
btnShortcuts.addEventListener('click', openShortcutsModal)
wireModalDismiss(shortcutsOverlay, shortcutsClose, closeShortcutsModal)

// ? opens/closes shortcut cheat sheet; Ctrl/Cmd+S triggers full Render & Download
document.addEventListener('keydown', (e) => {
  if (isEditableTarget(e.target, true)) return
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

wireModalDismiss(settingsOverlay, settingsClose, closeSettingsModal)
wireModalDismiss(recipeOverlay, recipeClose, closeRecipeLibrary)

// Recipe Library modal (Curated + Custom Library)
let activeRecipeTag: 'all' | 'custom' | RecipeTag = 'all'
let customLibrary: CustomRecipe[] = loadCustomLibrary()

for (const [val, label] of Object.entries(FilmSimLabels)) {
  const opt = document.createElement('option')
  opt.value = val
  opt.textContent = label
  recipeSimFilter.appendChild(opt)
}

function openRecipeLibrary() {
  renderRecipeGrid()
  recipeOverlay.classList.add('visible')
  recipeSearchInput.focus()
}

function closeRecipeLibrary() {
  recipeOverlay.classList.remove('visible')
}

async function promptTextDialog(title: string, label: string, initialValue = ''): Promise<string | null> {
  const wrap = el('div', undefined, 'settings-grid')
  const ctrl = el('div', undefined, 'control')
  ctrl.appendChild(el('label', label))
  const input = document.createElement('input')
  input.type = 'text'
  input.className = 'paste-name-input'
  input.value = initialValue
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      const primary = dialogActions.querySelector<HTMLButtonElement>('button.primary')
      primary?.click()
    }
  })
  ctrl.appendChild(input)
  wrap.appendChild(ctrl)
  setTimeout(() => { input.focus(); input.select() }, 30)
  const choice = await showDialog(title, wrap, [{ label: 'Cancel' }, { label: 'Save', primary: true }])
  if (choice !== 1) return null
  const trimmed = input.value.trim()
  return trimmed || null
}

btnSaveToLibrary.addEventListener('click', async () => {
  const defaultName = getDefaultRecipeCardName() || 'My Recipe'
  const name = await promptTextDialog('Save to Custom Library', 'Recipe name', defaultName)
  if (!name) return
  const res = addCustomRecipe(customLibrary, name, getCurrentUIValues())
  customLibrary = res.items
  saveCustomLibrary(customLibrary)
  renderRecipeGrid()
  showToast(res.duplicate ? `"${res.recipe.name}" already in Library` : `Saved "${res.recipe.name}" to Library`)
})

recipeSearchInput.addEventListener('input', renderRecipeGrid)
recipeSimFilter.addEventListener('change', renderRecipeGrid)
recipeChipsEl.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.recipe-chip')
  if (!btn) return
  activeRecipeTag = (btn.dataset.tag ?? 'all') as 'all' | 'custom' | RecipeTag
  recipeChipsEl.querySelectorAll('.recipe-chip').forEach(c => c.classList.toggle('active', c === btn))
  renderRecipeGrid()
})

function sendRecipeToSlot(recipe: { name: string; values: Readonly<PresetUIValues> }, slotIndex: number) {
  const slotId = store.slotMap[slotIndex]
  if (!slotId) return
  workingCopies.set(slotId, { name: recipe.name, values: { ...recipe.values } })
  selectPreset(slotId, true)
  renderPresetList()
  updatePresetBar()
  log(`Staged "${recipe.name}" in C${slotIndex + 1} (click Save Presets in Camera to write)`)
}

function copyRecipeUrlToClipboard(name: string, values: Readonly<PresetUIValues>, notifyDialog = false) {
  const url = `${location.origin}${location.pathname}${buildRecipeShareHash(name, values)}`
  navigator.clipboard.writeText(url).then(() => {
    log(`Link copied for "${name}"`)
    if (notifyDialog) {
      showDialog('Link Copied', `Shareable link for "${name}" copied to clipboard.`, [{ label: 'OK', primary: true }])
    } else {
      showToast(`Link copied for "${name}"`)
    }
  }).catch(() => {
    log('Failed to copy link to clipboard')
  })
}

function appendSlotSelect(actions: HTMLElement, recipe: { name: string; values: Readonly<PresetUIValues> }) {
  if (store.slotCount <= 0) return
  const slotSel = el('select', undefined, 'recipe-slot-select')
  const placeholder = el('option', 'Slot\u2026')
  placeholder.value = ''
  slotSel.appendChild(placeholder)
  for (let i = 0; i < store.slotCount; i++) {
    const opt = el('option', `C${i + 1}`)
    opt.value = String(i)
    slotSel.appendChild(opt)
  }
  slotSel.addEventListener('change', () => {
    if (!slotSel.value) return
    sendRecipeToSlot(recipe, parseInt(slotSel.value))
    slotSel.value = ''
    closeRecipeLibrary()
  })
  actions.appendChild(slotSel)
}

function renderCustomRecipeCard(rec: CustomRecipe): HTMLElement {
  const card = el('div', undefined, 'recipe-card')
  const head = el('div', undefined, 'recipe-card-head')
  head.appendChild(el('div', rec.name, 'recipe-card-title'))
  head.appendChild(el('span', 'Custom', 'recipe-badge recipe-badge-custom'))
  card.appendChild(head)

  const simLabel = FilmSimLabels[rec.values.filmSimulation] ?? 'Film Sim'
  const meta = el('div', `${simLabel} · Custom Library`, 'recipe-card-meta')
  card.appendChild(meta)

  const actions = el('div', undefined, 'recipe-card-actions')

  const tryBtn = el('button', 'Try', 'primary')
  tryBtn.addEventListener('click', () => {
    activeId = null
    tryingRecipeName = rec.name
    applyToUI(rec.name, rec.values)
    updateDRConstraints()
    renderPresetList()
    updatePresetBar()
    pushHistory(getCurrentUIValues())
    schedulePreview()
    closeRecipeLibrary()
    log(`Trying custom recipe "${rec.name}"`)
  })
  actions.appendChild(tryBtn)

  const addBtn = el('button', '+ Local')
  addBtn.addEventListener('click', () => {
    if (hasLocalDuplicate(store, rec.name, rec.values, workingCopies)) {
      showToast(`"${rec.name}" is already in Local presets`)
      return
    }
    const id = addLocalPreset(store, rec.name, rec.values)
    flushSaveLocal()
    selectPreset(id)
    closeRecipeLibrary()
    log(`Added "${rec.name}" to Local presets`)
  })
  actions.appendChild(addBtn)

  appendSlotSelect(actions, rec)

  actions.appendChild(el('div', undefined, 'recipe-card-actions-break'))

  const shareBtn = el('button', 'Share')
  shareBtn.addEventListener('click', () => copyRecipeUrlToClipboard(rec.name, rec.values, false))
  actions.appendChild(shareBtn)

  const renameBtn = el('button', 'Rename')
  renameBtn.addEventListener('click', async () => {
    const next = await promptTextDialog('Rename Recipe', 'New name', rec.name)
    if (!next || next === rec.name) return
    customLibrary = renameCustomRecipe(customLibrary, rec.id, next)
    saveCustomLibrary(customLibrary)
    renderRecipeGrid()
    showToast(`Renamed to "${next}"`)
  })
  actions.appendChild(renameBtn)

  const updateBtn = el('button', 'Update')
  updateBtn.title = 'Overwrite with current UI settings'
  updateBtn.addEventListener('click', async () => {
    const choice = await showDialog(
      'Update Custom Recipe',
      `Update "${rec.name}" with the current UI settings?`,
      [{ label: 'Cancel' }, { label: 'Update', primary: true }],
    )
    if (choice !== 1) return
    customLibrary = updateCustomRecipeValues(customLibrary, rec.id, getCurrentUIValues())
    saveCustomLibrary(customLibrary)
    renderRecipeGrid()
    showToast(`Updated "${rec.name}"`)
  })
  actions.appendChild(updateBtn)

  const delBtn = el('button', 'Delete', 'recipe-delete-btn')
  delBtn.addEventListener('click', async () => {
    const choice = await showDialog(
      'Delete Custom Recipe',
      `Delete "${rec.name}" from your Custom Library?`,
      [{ label: 'Cancel' }, { label: 'Delete', primary: true }],
    )
    if (choice !== 1) return
    customLibrary = deleteCustomRecipe(customLibrary, rec.id)
    saveCustomLibrary(customLibrary)
    renderRecipeGrid()
    showToast(`Deleted "${rec.name}"`)
  })
  actions.appendChild(delBtn)

  card.appendChild(actions)
  return card
}

function renderRecipeGrid() {
  recipeGridEl.replaceChildren()
  const q = recipeSearchInput.value.trim().toLowerCase()
  const simVal = recipeSimFilter.value ? parseInt(recipeSimFilter.value) : null

  const filteredCustom = (activeRecipeTag === 'all' || activeRecipeTag === 'custom')
    ? customLibrary.filter((rec) => {
        if (simVal !== null && rec.values.filmSimulation !== simVal) return false
        if (q) {
          const simName = (FilmSimLabels[rec.values.filmSimulation] ?? '').toLowerCase()
          if (!`${rec.name} ${simName} custom`.toLowerCase().includes(q)) return false
        }
        return true
      })
    : []

  const filteredCurated: CuratedRecipe[] = activeRecipeTag === 'custom'
    ? []
    : RECIPE_CATALOG.filter((rec) => {
        if (activeRecipeTag !== 'all' && !rec.tags.includes(activeRecipeTag as RecipeTag)) return false
        if (simVal !== null && rec.values.filmSimulation !== simVal) return false
        if (q) {
          const simName = (FilmSimLabels[rec.values.filmSimulation] ?? '').toLowerCase()
          const hay = `${rec.name} ${rec.author} ${simName} ${rec.notes ?? ''} ${rec.sensor}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })

  if (filteredCustom.length === 0 && filteredCurated.length === 0) {
    const emptyMsg = activeRecipeTag === 'custom'
      ? 'No custom recipes yet. Click "Save Current to Library" or open a shared #recipe link.'
      : 'No matching recipes.'
    recipeGridEl.appendChild(el('div', emptyMsg, 'backup-empty'))
    return
  }

  for (const rec of filteredCustom) {
    recipeGridEl.appendChild(renderCustomRecipeCard(rec))
  }

  for (const rec of filteredCurated) {
    const card = el('div', undefined, 'recipe-card')
    const head = el('div', undefined, 'recipe-card-head')
    head.appendChild(el('div', rec.name, 'recipe-card-title'))
    head.appendChild(el('span', rec.sensor, 'recipe-badge'))
    card.appendChild(head)

    const meta = el('div', undefined, 'recipe-card-meta')
    const simLabel = FilmSimLabels[rec.values.filmSimulation] ?? 'Film Sim'
    meta.append(document.createTextNode(`${simLabel} · by `))
    if (rec.sourceUrl) {
      const a = el('a', rec.author)
      a.href = rec.sourceUrl
      a.target = '_blank'
      a.rel = 'noopener'
      meta.appendChild(a)
    } else {
      meta.append(document.createTextNode(rec.author))
    }
    card.appendChild(meta)

    if (rec.notes) {
      card.appendChild(el('div', rec.notes, 'recipe-card-notes'))
    }

    const actions = el('div', undefined, 'recipe-card-actions')

    const tryBtn = el('button', 'Try', 'primary')
    tryBtn.addEventListener('click', () => {
      // Switch to an unslotted temporary preview so active Camera/Local presets are never mutated
      activeId = null
      tryingRecipeName = rec.name
      applyToUI(rec.name, rec.values)
      updateDRConstraints()
      renderPresetList()
      updatePresetBar()
      pushHistory(getCurrentUIValues())
      schedulePreview()
      closeRecipeLibrary()
      log(`Trying recipe "${rec.name}"`)
    })
    actions.appendChild(tryBtn)

    const addBtn = el('button', '+ Local')
    addBtn.addEventListener('click', () => {
      if (hasLocalDuplicate(store, rec.name, rec.values, workingCopies)) {
        log(`"${rec.name}" is already in Local presets`)
        return
      }
      const id = addLocalPreset(store, rec.name, rec.values)
      flushSaveLocal()
      selectPreset(id)
      closeRecipeLibrary()
      log(`Added "${rec.name}" to Local presets`)
    })
    actions.appendChild(addBtn)

    appendSlotSelect(actions, rec)

    card.appendChild(actions)
    recipeGridEl.appendChild(card)
  }
}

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
      const k = WB_KELVIN_PRESETS[Math.round(val)] ?? WB_KELVIN_PRESETS[24]
      s.display.textContent = k + 'K'
    } else if (key === 'exposure') {
      const ev = evThirdStepToMillistops(val) / 1000
      s.display.textContent = (ev >= 0 ? '+' : '') + ev.toFixed(1)
    } else {
      s.display.textContent = (val >= 0 ? '+' : '') + val.toString()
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

// Adjust tone and monochromatic slider ranges & steps for X-Processor 5 vs older bodies
function updateProcessorRanges(xp5: boolean) {
  const toneMin = xp5 ? '-4' : '-2'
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
}

let capturedMaxDR: number | null = null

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

  // Plus (HDR800+) is only valid on multi-frame HDR800+ RAFs (hidden on regular RAFs & camera slots)
  const plusOpt = Array.from(dRangePriSelect.options).find(o => parseInt(o.value) === DRangePriority.Plus)
  if (plusOpt) {
    const supportsHdr = !isCameraPreset && maxDR !== null && maxDR >= 800
    plusOpt.hidden = !supportsHdr
    plusOpt.disabled = !supportsHdr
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
  const idx = parseInt(sliders.wbColorTemp.input.value)
  return WB_KELVIN_PRESETS[idx] ?? WB_KELVIN_PRESETS[24]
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
  dynRangeSelect.value = vals.dynamicRange ? String(vals.dynamicRange) : ''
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
  monoShiftPad.setValue(vals.monoWC, vals.monoMG)

  presetBarName.value = name
  updateModifiedIndicators()
}

function setSlider(key: string, value: number) {
  const s = sliders[key as keyof typeof sliders]
  if (!s) return
  if (key === 'wbColorTemp') {
    s.input.value = String(nearestKelvinIndex(value))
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
  libBtn.addEventListener('click', openRecipeLibrary)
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
    { label: 'Export .FP1 (X RAW Studio)', onClick: () => exportPresetFp1(), disabled: !activeId },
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
    header.textContent = 'On Camera'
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

    item.appendChild(slot)
    item.appendChild(name)

    if (pid) {
      item.addEventListener('click', () => selectPreset(pid))
    }

    wireSlotDrag(item, i)
    presetListEl.appendChild(item)
  }

  // "Save Presets in Camera" button — right below camera slots
  if (store.slotCount > 0) {
    presetListEl.appendChild(savePresetWrap)
  }

  // Section 2: Local presets — entire section is a drop target for camera/raf → local copy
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

      const spacer = document.createElement('span')
      spacer.className = 'preset-slot'
      spacer.textContent = ''

      const name = document.createElement('span')
      name.className = 'preset-name'
      const dn = displayName(pid)
      name.textContent = isPresetDirty(pid) ? dn + ' *' : dn

      const del = document.createElement('button')
      del.className = 'preset-delete'
      del.textContent = '\u00d7'
      del.title = 'Delete preset'
      del.addEventListener('click', (e) => {
        e.stopPropagation()
        deleteLocalPreset(pid)
      })

      item.appendChild(spacer)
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

/** Create a new local preset from current UI values. */
function addNewPreset() {
  const base = 'New Preset'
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

/** Build a human-readable label for a grain effect combined value. */
function grainLabel(combined: number): string {
  if (combined === 0) return 'Off'
  const strength = GrainStrengthLabels[combined & 0xFF]
  const size = GrainSizeLabels[(combined >> 8) & 0xFF]
  if (!strength) return `Unknown (${combined})`
  return `${strength} ${size ?? 'Small'}`
}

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

  copyRecipeUrlToClipboard(name, values, true)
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

/** Trigger a JSON file download with deferred ObjectURL cleanup. */
function downloadJsonFile(filename: string, payload: unknown) {
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename)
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

pasteCancelBtn.addEventListener('click', hidePasteOverlay)
pasteImportBtn.addEventListener('click', handlePasteImport)

/** Update the preset bar (right sidebar header). */
function updatePresetBar() {
  if (activeId) {
    tryingRecipeName = null
    presetBarName.disabled = false
    const dirty = isPresetDirty(activeId)
    presetDirtyEl.classList.toggle('visible', dirty)
    btnRevertPreset.classList.toggle('visible', dirty)
  } else {
    presetBarName.value = tryingRecipeName ? `Trying '${tryingRecipeName}'` : 'No preset selected'
    presetBarName.disabled = true
    presetDirtyEl.classList.remove('visible')
    btnRevertPreset.classList.remove('visible')
  }

  const dirty = isAnythingDirty(store, workingCopies)
  savePresetWrap.hidden = store.slotCount === 0
  btnSavePresets.disabled = !dirty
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
  const token = beginRenderStatus('Previewing...')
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
  const token = beginRenderStatus('Rendering full output...')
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
  for (const { el, field } of CONTROL_FIELDS) {
    const group = el.closest('.control')
    if (!group) continue
    const modified = asShotValues !== null && Math.abs(current[field] - asShotValues[field]) > 1e-6
    group.classList.toggle('modified', modified)
  }
}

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
  showLoading('Connecting...')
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

  showLoading('Loading presets...')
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

const DIFF_FIELDS: Array<{ key: keyof PresetUIValues; label: string; fmt?: (v: number) => string }> = [
  { key: 'filmSimulation', label: 'Film Sim', fmt: v => FilmSimLabels[v] ?? String(v) },
  { key: 'dynamicRange', label: 'DR', fmt: v => DynRangeLabels[v] ?? 'Auto' },
  { key: 'dRangePriority', label: 'DR-P', fmt: v => DRangePriorityLabels[v] ?? String(v) },
  { key: 'grainEffect', label: 'Grain', fmt: v => grainLabel(v) },
  { key: 'colorChrome', label: 'Color Chrome', fmt: v => ColorChromeLabels[v] ?? String(v) },
  { key: 'colorChromeFxBlue', label: 'FX Blue', fmt: v => ColorChromeFxBlueLabels[v] ?? String(v) },
  { key: 'smoothSkin', label: 'Smooth Skin', fmt: v => SmoothSkinLabels[v] ?? String(v) },
  { key: 'whiteBalance', label: 'WB', fmt: v => WBModeLabels[v] ?? String(v) },
  { key: 'wbColorTemp', label: 'Kelvin', fmt: v => `${v}K` },
  { key: 'wbShiftR', label: 'WB R', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'wbShiftB', label: 'WB B', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'highlightTone', label: 'Highlights', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'shadowTone', label: 'Shadows', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'color', label: 'Color', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'monoWC', label: 'Mono WC', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'monoMG', label: 'Mono MG', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'sharpness', label: 'Sharpness', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'noiseReduction', label: 'NR', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'clarity', label: 'Clarity', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'exposure', label: 'Exposure', fmt: v => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)) },
]

function buildPreWriteDiffNode(dirtySlots: number[]): Node {
  const frag = document.createDocumentFragment()
  const slotNames = dirtySlots.map(i => `C${i + 1}`).join(', ')
  frag.append(el('div', `Write changes to ${slotNames}? This will overwrite the current presets on the camera.`))
  const list = el('div', undefined, 'preset-diff-list')

  for (const slotIdx of dirtySlots) {
    const presetId = store.slotMap[slotIdx]
    if (!presetId) continue
    const wc = workingCopies.get(presetId)
    const preset = store.presets.get(presetId)
    const nextName = wc?.name ?? preset?.name ?? `C${slotIdx + 1}`
    const nextValues = wc?.values ?? preset?.values
    if (!nextValues) continue

    const origId = store.originalSlotMap[slotIdx]
    const origSnap = origId ? store.cameraSnapshots.get(origId) ?? null : null

    const card = el('div', undefined, 'preset-diff-slot')
    const header = el('div', undefined, 'preset-diff-header')
    if (origSnap && origSnap.name !== nextName) {
      header.append(`C${slotIdx + 1} \u00b7 ${origSnap.name}`, el('span', ' \u2192 ', 'preset-diff-arrow'), nextName)
    } else {
      header.textContent = `C${slotIdx + 1} \u00b7 ${nextName}`
    }
    card.appendChild(header)

    const changesEl = el('div', undefined, 'preset-diff-changes')
    const diffs: string[] = []
    if (origSnap) {
      for (const f of DIFF_FIELDS) {
        const oldVal = origSnap.values[f.key]
        const newVal = nextValues[f.key]
        if (oldVal !== newVal) {
          const fmt = f.fmt ?? ((v: number) => String(v))
          diffs.push(`${f.label}: ${fmt(oldVal)} \u2192 ${fmt(newVal)}`)
        }
      }
    }
    changesEl.textContent = diffs.length > 0 ? diffs.join(', ') : (origSnap ? 'Slot reassigned / renamed' : 'New preset')
    card.appendChild(changesEl)
    list.appendChild(card)
  }

  frag.appendChild(list)
  return frag
}

btnSavePresets.addEventListener('click', async () => {
  if (!camera) return

  const dirtySlots = getDirtySlots(store, workingCopies)
  if (dirtySlots.length === 0) return

  // Pre-write per-slot diff confirmation dialog
  const choice = await showDialog(
    'Save to Camera',
    buildPreWriteDiffNode(dirtySlots),
    [{ label: 'Cancel' }, { label: 'Save to Camera', primary: true }],
  )
  if (choice !== 1) return

  btnSavePresets.disabled = true
  showLoading('Saving presets...')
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

      showLoading(`Saving C${slotIdx + 1}: "${name}"...`)
      log(`Writing C${slotIdx + 1}: "${name}"...`)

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
      showLoading('Verifying...')
      log('Re-scanning presets to confirm...')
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
  btnScanProps.textContent = 'Scanning...'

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
    btnScanProps.textContent = 'Dump Props'
    btnScanProps.disabled = false
  }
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
const toastEl = $('toast')
let toastTimer: ReturnType<typeof setTimeout> | null = null
function showToast(msg: string) {
  toastEl.textContent = msg
  toastEl.classList.add('visible')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('visible')
    toastTimer = null
  }, 1800)
}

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
  folderNavEl.hidden = !hasFolder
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
  btnLoadSidecar.textContent = `Load ${sidecar.ext} sidecar`
  btnLoadSidecar.hidden = false
}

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
  const curOpt = el('option', 'Current UI Settings')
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

batchCancelBtn.addEventListener('click', () => {
  if (batchAbort) {
    batchAbort.abort()
    batchStatusEl.textContent = 'Cancelling after current file...'
  } else {
    batchOverlay.classList.remove('visible')
  }
})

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
  const res = addCustomRecipe(customLibrary, safeName, decoded.values)
  customLibrary = res.items
  saveCustomLibrary(customLibrary)
  renderRecipeGrid()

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
    log(`'${res.recipe.name}' is already in Recipe Library`)
    showDialog('Already in Recipe Library', `'${res.recipe.name}' is already in Recipe Library.`, [{ label: 'OK', primary: true }])
  } else {
    log(`Added '${res.recipe.name}' to Recipe Library`)
    showDialog('Recipe Library', `Added '${res.recipe.name}' to Recipe Library`, [{ label: 'OK', primary: true }])
  }
}
importFromUrlHash()
window.addEventListener('hashchange', importFromUrlHash)

log('FilmKit Studio ready. Connect your camera to begin.')

// ==========================================================================
// Mobile tab switching
// ==========================================================================

const mobileTabs = document.getElementById('mobile-tabs')
const appEl = document.querySelector('.app') as HTMLElement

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

const swUpdateBanner = $('sw-update-banner')
const swUpdateReload = $<HTMLButtonElement>('sw-update-reload')
const swUpdateDismiss = $<HTMLButtonElement>('sw-update-dismiss')

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  let waitingWorker: ServiceWorker | null = null
  let userTriggeredReload = false
  let reloading = false

  const showUpdateBanner = (worker: ServiceWorker) => {
    waitingWorker = worker
    swUpdateBanner.hidden = false
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!userTriggeredReload || reloading) return
    reloading = true
    window.location.reload()
  })

  swUpdateDismiss.addEventListener('click', () => {
    swUpdateBanner.hidden = true
  })

  swUpdateReload.addEventListener('click', async () => {
    if (!waitingWorker) return
    if (isAnythingDirty(store, workingCopies)) {
      const choice = await showDialog(
        'Unsaved Camera Changes',
        'You have unsaved changes to camera presets. Reload anyway to apply the update?',
        [{ label: 'Later' }, { label: 'Reload Now', primary: true }],
      )
      if (choice !== 1) return
    }
    userTriggeredReload = true
    swUpdateBanner.hidden = true
    waitingWorker.postMessage({ type: 'SKIP_WAITING' })
  })

  const registerSw = () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      log('Service Worker registered (offline ready)')
      if (reg.waiting) showUpdateBanner(reg.waiting)
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(installing)
          }
        })
      })
    }).catch((err) => {
      log(`Service Worker registration skipped: ${err}`)
    })
  }
  if (document.readyState === 'complete') registerSw()
  else window.addEventListener('load', registerSw, { once: true })
}
