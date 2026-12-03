/**
 * Shareable Card export modal controller (live preview, local fonts, full-res JPEG export).
 */

import {
  renderRecipeCard,
  type RecipeCardBorder,
  type RecipeCardOptions,
  type RecipeCardTheme,
} from '../export/recipe-card.ts'
import { patchProfile, type ConversionParams } from '../profile/d185.ts'
import { ColorSpace, FileType, ImageQuality, ImageSize } from '../profile/enums.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import type { CameraBackend } from '../ptp/backend.ts'
import type { ExifSummary } from '../util/exif.ts'
import { downloadBlob, wireModalDismiss } from './dom.ts'

export interface RecipeCardModalDeps {
  openBtn: HTMLButtonElement
  overlay: HTMLElement
  closeBtn: HTMLButtonElement
  dialogOverlay: HTMLElement
  canvas: HTMLCanvasElement
  resultImg: HTMLImageElement
  themeSelect: HTMLSelectElement
  borderSelect: HTMLSelectElement
  fontSelect: HTMLSelectElement
  loadFontsBtn: HTMLButtonElement
  captionInput: HTMLInputElement
  showSim: HTMLInputElement
  showSettings: HTMLInputElement
  showExif: HTMLInputElement
  showCamera: HTMLInputElement
  downloadBtn: HTMLButtonElement
  outputFormatSelect: HTMLSelectElement
  outputSizeSelect: HTMLSelectElement
  outputQualitySelect: HTMLSelectElement
  outputColorSpaceSelect: HTMLSelectElement
  getCamera: () => CameraBackend | null
  getResultBlobUrl: () => string | null
  getRafFileName: () => string
  getCurrentUIValues: () => PresetUIValues
  getSettings: () => ConversionParams
  getLastParsedExif: () => ExifSummary | null
  showToast: (msg: string) => void
  log: (msg: string) => void
}

type LocalFontEntry = { family: string }
type QueryLocalFontsFn = () => Promise<LocalFontEntry[]>

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = (err) => { URL.revokeObjectURL(url); reject(err) }
    img.src = url
  })
}

export function initRecipeCardModal(deps: RecipeCardModalDeps): void {
  function getOptions(): RecipeCardOptions {
    return {
      theme: (deps.themeSelect.value as RecipeCardTheme) || 'light',
      border: (deps.borderSelect.value as RecipeCardBorder) || 'polaroid',
      font: deps.fontSelect.value || 'auto',
      caption: deps.captionInput.value,
      values: deps.getCurrentUIValues(),
      exif: deps.getLastParsedExif(),
      showFilmSim: deps.showSim.checked,
      showSettings: deps.showSettings.checked,
      showExif: deps.showExif.checked,
      showCameraLens: deps.showCamera.checked,
    }
  }

  function updatePreview() {
    if (!deps.overlay.classList.contains('visible')) return
    renderRecipeCard(deps.canvas, deps.resultImg, getOptions(), 900)
  }

  function openModal() {
    if (!deps.getResultBlobUrl() || !deps.resultImg.naturalWidth) return
    const raf = deps.getRafFileName()
    deps.captionInput.value = raf ? raf.replace(/\.raf$/i, '') : ''
    deps.overlay.classList.add('visible')
    updatePreview()
  }

  function closeModal() {
    deps.overlay.classList.remove('visible')
  }

  deps.openBtn.addEventListener('click', openModal)
  wireModalDismiss(deps.overlay, deps.closeBtn, deps.dialogOverlay, closeModal)

  for (const ctrl of [deps.themeSelect, deps.borderSelect, deps.fontSelect, deps.showSim, deps.showSettings, deps.showExif, deps.showCamera]) {
    ctrl.addEventListener('change', updatePreview)
  }
  deps.captionInput.addEventListener('input', updatePreview)

  if (typeof (window as unknown as { queryLocalFonts?: QueryLocalFontsFn }).queryLocalFonts !== 'function') {
    deps.loadFontsBtn.hidden = true
  }

  let localFontsLoaded = false
  deps.loadFontsBtn.addEventListener('click', async () => {
    const query = (window as unknown as { queryLocalFonts?: QueryLocalFontsFn }).queryLocalFonts
    if (typeof query !== 'function') return
    deps.loadFontsBtn.disabled = true
    try {
      const fonts = await query()
      const families = Array.from(new Set(fonts.map(f => f.family).filter(Boolean))).sort((a, b) => a.localeCompare(b))
      if (families.length === 0) {
        deps.showToast('No local fonts found')
        return
      }
      const existingGroup = deps.fontSelect.querySelector('optgroup[data-local="1"]')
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
      deps.fontSelect.appendChild(group)
      localFontsLoaded = true
      deps.loadFontsBtn.textContent = `Local (${families.length})`
      deps.showToast(`Loaded ${families.length} local fonts`)
    } catch (err) {
      deps.log(`Local font access failed: ${err}`)
      deps.showToast('Local font permission denied')
    } finally {
      deps.loadFontsBtn.disabled = localFontsLoaded
    }
  })

  deps.downloadBtn.addEventListener('click', async () => {
    if (!deps.resultImg.naturalWidth) return
    const prevLabel = deps.downloadBtn.textContent
    deps.downloadBtn.disabled = true
    try {
      let sourceImg = deps.resultImg
      const fmt = parseInt(deps.outputFormatSelect.value) || FileType.JPEG
      const isJpegFmt = fmt === FileType.JPEG
      const effectiveQuality = isJpegFmt
        ? (parseInt(deps.outputQualitySelect.value) || ImageQuality.Fine)
        : ImageQuality.Fine

      const camera = deps.getCamera()
      if (camera?.connected && camera.rafLoaded) {
        const jpegOverrides: Partial<ConversionParams> = {
          fileType: FileType.JPEG,
          imageSize: parseInt(deps.outputSizeSelect.value) || ImageSize.L_3x2,
          imageQuality: effectiveQuality,
          colorSpace: parseInt(deps.outputColorSpaceSelect.value) || ColorSpace.sRGB,
        }
        deps.downloadBtn.textContent = 'Exporting full-res\u2026'
        const fullBytes = await camera.reconvert(
          (base) => patchProfile(base, { ...deps.getSettings(), ...jpegOverrides }),
          { fullResolution: true, thumbnail: false, timeoutMs: 60_000, cancellable: false },
        )
        const fullBlob = new Blob([fullBytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })
        sourceImg = await loadImageFromBlob(fullBlob)
      }

      // Match Fuji's high in-camera JPEG retention (0.985 for Fine, 0.94 for Normal)
      const canvasQuality = effectiveQuality === ImageQuality.Normal ? 0.94 : 0.985
      const opts = getOptions()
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
        const base = (deps.getRafFileName() || 'photo').replace(/\.raf$/i, '')
        downloadBlob(blob, `${base}-card.jpg`)
        deps.showToast('Card downloaded')
      } else {
        deps.showToast('Card render failed')
      }
    } catch (err) {
      deps.log(`Card render error: ${err}`)
      deps.showToast('Card render failed')
    } finally {
      deps.downloadBtn.textContent = prevLabel
      deps.downloadBtn.disabled = false
    }
  })
}
