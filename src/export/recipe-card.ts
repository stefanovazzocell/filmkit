/**
 * Configurable Shareable Recipe Card canvas renderer (zero dependencies).
 *
 * Renders the current converted photo inside a Polaroid, Minimal Border, Dark,
 * or Light frame with selectable recipe metadata, EXIF exposure, camera/lens,
 * and optional custom caption.
 */

import {
  ColorChromeLabels,
  DynRangeLabels,
  FilmSimLabels,
  GrainSizeLabels,
  GrainStrengthLabels,
  NO_COLOR_SIMS,
  WBMode,
  WBModeLabels,
} from '../profile/enums.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import type { ExifSummary } from '../util/exif.ts'

export type RecipeCardTheme = 'light' | 'dark'
export type RecipeCardBorder = 'polaroid' | 'minimal'

export interface RecipeCardOptions {
  theme: RecipeCardTheme
  border: RecipeCardBorder
  font?: string
  caption: string
  values: Readonly<PresetUIValues>
  exif: ExifSummary | null
  showFilmSim: boolean
  showSettings: boolean
  showExif: boolean
  showCameraLens: boolean
}

const FONT_SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'
const FONT_SERIF = 'Georgia, "Times New Roman", serif'

/** Resolve title and metadata CSS font-family stacks from the selected card font option. */
export function resolveCardFonts(font?: string): { titleFont: string; monoFont: string } {
  const f = (font ?? 'auto').trim()
  if (!f || f === 'auto') return { titleFont: FONT_SANS, monoFont: FONT_MONO }
  if (f === 'sans') return { titleFont: FONT_SANS, monoFont: FONT_SANS }
  if (f === 'mono') return { titleFont: FONT_MONO, monoFont: FONT_MONO }
  if (f === 'serif') return { titleFont: FONT_SERIF, monoFont: FONT_SERIF }
  const safe = f.replace(/["\\;\r\n]/g, '')
  if (!safe) return { titleFont: FONT_SANS, monoFont: FONT_MONO }
  const stack = `"${safe}", ${FONT_SANS}`
  return { titleFont: stack, monoFont: stack }
}

export interface RecipeCardLines {
  title: string
  subtitle: string
  settingsLine: string
  exifLine: string
  cameraLine: string
}

function fmtSigned(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}

function fmtExposure(sec?: number): string | null {
  if (!sec || sec <= 0) return null
  if (sec >= 1) return `${Number(sec.toFixed(1))}s`
  return `1/${Math.round(1 / sec)}s`
}

/** Pure metadata formatter (testable in Node.js without DOM/canvas). */
export function buildRecipeCardLines(opts: RecipeCardOptions): RecipeCardLines {
  const { values, exif } = opts
  const title = opts.caption.trim()
  const filmSim = FilmSimLabels[values.filmSimulation] ?? 'Provia'
  const subtitle = opts.showFilmSim ? filmSim : ''

  let settingsLine = ''
  if (opts.showSettings) {
    const parts: string[] = []
    const dr = DynRangeLabels[values.dynamicRange]
    if (values.dynamicRange && dr) parts.push(dr)
    const wb = values.whiteBalance === WBMode.ColorTemp
      ? `${values.wbColorTemp}K`
      : (WBModeLabels[values.whiteBalance] ?? 'Auto')
    const wbShift = (values.wbShiftR || values.wbShiftB)
      ? ` (R:${fmtSigned(values.wbShiftR)} B:${fmtSigned(values.wbShiftB)})`
      : ''
    parts.push(`WB ${wb}${wbShift}`)
    parts.push(`H:${fmtSigned(values.highlightTone)} S:${fmtSigned(values.shadowTone)}`)
    if (!NO_COLOR_SIMS.has(values.filmSimulation)) {
      parts.push(`Col:${fmtSigned(values.color)}`)
    }
    if (values.grainEffect) {
      const gs = GrainStrengthLabels[values.grainEffect & 0xFF] ?? ''
      const gz = GrainSizeLabels[(values.grainEffect >> 8) & 0xFF] ?? ''
      if (gs) parts.push(`Grain ${gs}${gz ? ' ' + gz : ''}`)
    }
    if (values.colorChrome) {
      parts.push(`CCE ${ColorChromeLabels[values.colorChrome] ?? ''}`)
    }
    if (values.clarity) parts.push(`Clr:${fmtSigned(values.clarity)}`)
    settingsLine = parts.join('  ·  ')
  }

  let exifLine = ''
  if (opts.showExif && exif) {
    const parts: string[] = []
    if (exif.focalLength) parts.push(`${Math.round(exif.focalLength)}mm`)
    if (exif.fNumber) parts.push(`f/${Number(exif.fNumber.toFixed(1))}`)
    const exp = fmtExposure(exif.exposureTime)
    if (exp) parts.push(exp)
    if (exif.iso) parts.push(`ISO ${exif.iso}`)
    exifLine = parts.join('  ·  ')
  }

  let cameraLine = ''
  if (opts.showCameraLens && exif) {
    const parts = [exif.model, exif.lens].filter(Boolean)
    cameraLine = parts.join('  ·  ')
  }

  return { title, subtitle, settingsLine, exifLine, cameraLine }
}

const THEME_PALETTES: Record<RecipeCardTheme, {
  bg: string
  title: string
  sub: string
  meta: string
  rule: string
}> = {
  light: {
    bg: '#f7f5f0',
    title: '#161618',
    sub: '#44444a',
    meta: '#6b6b73',
    rule: '#e2dfd7',
  },
  dark: {
    bg: '#121214',
    title: '#f4f4f6',
    sub: '#c4a87c',
    meta: '#8e8e98',
    rule: '#26262b',
  },
}

const BORDER_METRICS: Record<RecipeCardBorder, {
  padRatio: number
  bottomExtra: number
}> = {
  polaroid: { padRatio: 0.055, bottomExtra: 0.17 },
  minimal: { padRatio: 0.03, bottomExtra: 0.12 },
}

/** Render a shareable recipe card into `canvas` from an already-loaded HTMLImageElement. */
export function renderRecipeCard(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  opts: RecipeCardOptions,
  maxPhotoWidth = 1400,
): void {
  const natW = img.naturalWidth
  const natH = img.naturalHeight
  if (!natW || !natH) return

  const palette = THEME_PALETTES[opts.theme]
  const metrics = BORDER_METRICS[opts.border]
  const photoW = Math.min(maxPhotoWidth, natW)
  const photoH = Math.round(natH * (photoW / natW))
  const pad = Math.round(photoW * metrics.padRatio)
  const lines = buildRecipeCardLines(opts)

  const hasHeader = Boolean(lines.title || lines.subtitle)
  const metaLines = [lines.settingsLine, lines.exifLine, lines.cameraLine].filter(Boolean)
  const hasFooter = hasHeader || metaLines.length > 0

  const baseUnit = Math.max(12, Math.round(photoW * 0.017))
  const footerHeight = hasFooter
    ? Math.max(
        Math.round(photoW * metrics.bottomExtra),
        pad + (hasHeader ? baseUnit * 2.1 : 0) + metaLines.length * (baseUnit * 1.45) + pad * 0.6,
      )
    : pad

  const totalW = photoW + pad * 2
  const totalH = photoH + pad + footerHeight
  canvas.width = totalW
  canvas.height = totalH

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  // Background
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, totalW, totalH)

  // Photo
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, pad, pad, photoW, photoH)

  if (!hasFooter) return

  let y = pad + photoH + Math.round(baseUnit * 1.55)
  ctx.textBaseline = 'alphabetic'
  const { titleFont, monoFont } = resolveCardFonts(opts.font)

  if (hasHeader) {
    ctx.textAlign = 'left'
    if (lines.title) {
      ctx.fillStyle = palette.title
      ctx.font = `600 ${Math.round(baseUnit * 1.35)}px ${titleFont}`
      ctx.fillText(lines.title, pad, y, photoW * 0.68)
    }
    if (lines.subtitle) {
      ctx.textAlign = lines.title ? 'right' : 'left'
      ctx.fillStyle = palette.sub
      ctx.font = `500 ${Math.round(baseUnit * 1.0)}px ${monoFont}`
      ctx.fillText(lines.subtitle.toUpperCase(), lines.title ? pad + photoW : pad, y, photoW * 0.36)
    }
    y += Math.round(baseUnit * 0.7)
    if (metaLines.length > 0) {
      ctx.strokeStyle = palette.rule
      ctx.lineWidth = Math.max(1, Math.round(photoW / 900))
      ctx.beginPath()
      ctx.moveTo(pad, y)
      ctx.lineTo(pad + photoW, y)
      ctx.stroke()
      y += Math.round(baseUnit * 1.25)
    }
  }

  ctx.textAlign = 'left'
  ctx.fillStyle = palette.meta
  ctx.font = `400 ${Math.round(baseUnit * 0.88)}px ${monoFont}`
  for (const line of metaLines) {
    ctx.fillText(line, pad, y, photoW)
    y += Math.round(baseUnit * 1.35)
  }
}
