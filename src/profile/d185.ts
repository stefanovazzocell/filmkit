/**
 * D185 profile patching and reading.
 *
 * The 0xD185 binary profile header is 0x201 (513) bytes:
 *   [0..1]     uint16 LE: n_props (0x1D = 29 in standard format)
 *   [2]        uint8:     IOPCode UTF-16LE char count
 *   [3..0x200] UTF-16LE IOPCode string, zero-padded to 0x201
 * Followed by up to 29 × uint32 LE parameters starting at fixed offset 0x201
 * (standard total length = 0x201 + 29 * 4 = 629 bytes).
 *
 * Cameras often return truncated profiles (e.g. 601 or 625 bytes), while
 * X RAW Studio always writes the full 629-byte structure with n_props = 0x1D.
 * We preserve the camera's header and untouched parameter slots so EXIF
 * sentinels remain intact.
 */

import {
  DRangePriority,
  MONOCHROME_TONE_SIMS,
  NO_COLOR_SIMS,
  NR_ENCODE,
  UI_DR_TO_PRESET,
  UI_GRAIN_TO_PRESET,
  WBMode,
  WBShootCond,
  encodeTone,
  nearestKelvinPreset,
  snapExposureBias,
} from './enums.ts'

/** Fixed byte offset where the uint32 parameter array begins */
export const D185_PARAMS_OFFSET = 0x201
/** Standard number of uint32 parameters in a full d185 profile */
export const D185_NUM_PARAMS = 29
/** Standard full d185 profile length in bytes (0x201 + 29 * 4 = 629) */
export const D185_STANDARD_SIZE = D185_PARAMS_OFFSET + D185_NUM_PARAMS * 4

/** User-friendly parameters for conversion */
export interface ConversionParams {
  filmSimulation?: number
  exposureBias?: number    // in millistops (e.g., 1000 = +1.0 EV)
  highlightTone?: number   // -2 to +4 (half-steps on X-Processor 5)
  shadowTone?: number      // -2 to +4 (half-steps on X-Processor 5)
  color?: number           // -4 to +4
  sharpness?: number       // -4 to +4
  noiseReduction?: number  // -4 to +4
  clarity?: number         // -5 to +5
  dynamicRange?: number
  whiteBalance?: number
  wbShiftR?: number
  wbShiftB?: number
  wbColorTemp?: number
  grainEffect?: number
  smoothSkinEffect?: number
  wideDRange?: number         // D Range Priority
  colorChromeEffect?: number
  colorChromeFxBlue?: number
  monoWC?: number             // Monochromatic Warm/Cool (-18..+18 on X-Processor 5)
  monoMG?: number             // Monochromatic Magenta/Green (-18..+18 on X-Processor 5)
  fileType?: number           // FileType enum (JPEG / TIFF8 / TIFF16 / HEIF)
  imageSize?: number          // ImageSize enum (L/M/S × 3:2, 16:9, 1:1)
  imageQuality?: number       // ImageQuality enum (Fine / Normal)
  colorSpace?: number         // ColorSpace enum (sRGB / AdobeRGB)
  lensModulationOpt?: number  // 1=ON, 2=OFF
}

// ==========================================================================
// D185 parameter layout (offset from 0x201)
// ==========================================================================

/**
 * Standard d185 parameter indices (uint32 LE slots starting at offset 0x201).
 * Matches libfuji (fp/src/d185.c) and rawji (fuji_profile.py).
 */
export const D185Idx = {
  ShootingCondition:   0,
  FileType:            1,
  ImageSize:           2,
  ImageQuality:        3,
  ExposureBias:        4,
  DynamicRange:        5,   // raw percentage: 100/200/400
  WideDRange:          6,   // D-Range Priority
  FilmSimulation:      7,
  GrainEffect:         8,   // flat enum: 1=Off 2=WkSm 3=StrSm 4=WkLg 5=StrLg
  ColorChrome:         9,   // 1-indexed: 1=Off 2=Weak 3=Strong
  WBShootCond:        10,   // 1=ON (As Shot), 2=OFF (use WhiteBalance mode)
  WhiteBalance:       11,   // 0 = As Shot / sentinel
  WBShiftR:           12,
  WBShiftB:           13,
  WBColorTemp:        14,
  HighlightTone:      15,   // ×10
  ShadowTone:         16,   // ×10
  Color:              17,   // ×10
  Sharpness:          18,   // ×10
  NoiseReduction:     19,   // proprietary Fuji encoding (0x8000 = -4 / sentinel)
  LensModulationOpt:  20,   // 1=ON, 2=OFF
  ColorSpace:         21,   // 1=sRGB, 2=AdobeRGB
  BlackImageTone:     22,   // Monochromatic Warm/Cool ×10
  SmoothSkin:         23,   // 1-indexed: 1=Off 2=Weak 3=Strong
  CCFxBlue:           24,   // 1-indexed: 1=Off 2=Weak 3=Strong
  MonochromaticRG:    25,   // Monochromatic Magenta/Green ×10
  Clarity:            26,   // ×10
} as const

/** Read the IOPCode hex string (e.g. "FA179502") from a d185 profile header, or null. */
export function readIOPCode(profile: Uint8Array): string | null {
  if (profile.length < 5) return null
  const charCount = profile[2]
  if (charCount === 0 || 3 + charCount * 2 > profile.length) return null

  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength)
  let out = ''
  for (let i = 0; i < charCount; i++) {
    const ch = view.getUint16(3 + i * 2, true)
    if (ch === 0) break
    out += String.fromCharCode(ch)
  }
  return out.length > 0 ? out : null
}

/** Whether a d185 profile's IOPCode identifies an X-Processor 5 camera (e.g. X-T5, X100VI). */
export function isXProcessor5(profile: Uint8Array): boolean {
  const iopStr = readIOPCode(profile)
  if (!iopStr) return false
  const iop = parseInt(iopStr, 16)
  return !Number.isNaN(iop) && (iop & 0x00ffff00) === 0x00179500
}

/**
 * Safely read a signed int32 parameter from a d185 profile at fixed offset 0x201.
 * Returns 0 if the camera returned a truncated profile that omits this slot.
 */
export function readD185Param(profile: Uint8Array, idx: number): number {
  const pos = D185_PARAMS_OFFSET + idx * 4
  if (pos + 4 > profile.length) return 0
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength)
  return view.getInt32(pos, true)
}

/**
 * Maximum Dynamic Range (100, 200, 400, or 800 for HDR800+) supported by a captured RAF.
 *
 * Fujifilm Dynamic Range expansion is baked into sensor exposure at capture time
 * (DR200 = -1 EV, DR400 = -2 EV, HDR800+ = multi-frame composite). Selecting a higher
 * DR or D-Range Priority than captured in the RAW causes highlight/color corruption.
 */
export function getCapturedMaxDR(baseProfile: Uint8Array): number {
  const baseDR = readD185Param(baseProfile, D185Idx.DynamicRange)
  const baseWideDR = readD185Param(baseProfile, D185Idx.WideDRange)
  const validBaseDR = (baseDR === 100 || baseDR === 200 || baseDR === 400 || baseDR === 800) ? baseDR : 100
  const wideDRImplied = baseWideDR === DRangePriority.Plus ? 800
    : baseWideDR === DRangePriority.Strong ? 400
    : baseWideDR === DRangePriority.Weak ? 200 : 100
  return Math.max(validBaseDR, wideDRImplied)
}

/**
 * Patch the camera's base d185 profile with user changes.
 *
 * Always outputs at least the full 629-byte standard profile (n_props = 0x1D,
 * parameters starting at 0x201), preserving the camera's header/IOPCode and
 * any untouched parameter slots from baseProfile.
 */
export function patchProfile(
  baseProfile: Uint8Array,
  changes: ConversionParams,
): Uint8Array<ArrayBuffer> {
  const outSize = Math.max(D185_STANDARD_SIZE, baseProfile.length)
  const patched = new Uint8Array(outSize) as Uint8Array<ArrayBuffer>
  patched.set(baseProfile)

  const view = new DataView(patched.buffer)
  const baseNumParams = baseProfile.length >= 2 ? view.getUint16(0, true) : 0
  view.setUint16(0, Math.max(D185_NUM_PARAMS, baseNumParams), true)

  const set = (idx: number, val: number) =>
    view.setInt32(D185_PARAMS_OFFSET + idx * 4, val, true)

  const baseFilmSim = readD185Param(baseProfile, D185Idx.FilmSimulation)
  const effectiveFilmSim = changes.filmSimulation ?? baseFilmSim
  const isNoColor = NO_COLOR_SIMS.has(effectiveFilmSim)
  const isMonoTone = MONOCHROME_TONE_SIMS.has(effectiveFilmSim)
  const baseWasMonoTone = MONOCHROME_TONE_SIMS.has(baseFilmSim)

  // Clamp DR / D-Range Priority to what the RAF's captured exposure supports
  const baseDR = readD185Param(baseProfile, D185Idx.DynamicRange)
  const baseWideDR = readD185Param(baseProfile, D185Idx.WideDRange)
  const maxDR = getCapturedMaxDR(baseProfile)
  const maxWideDR = maxDR >= 800 ? DRangePriority.Plus
    : maxDR >= 400 ? DRangePriority.Strong
    : maxDR >= 200 ? DRangePriority.Weak : DRangePriority.Off
  const requestedWideDR = changes.wideDRange === DRangePriority.Auto ? DRangePriority.Off : changes.wideDRange
  const effectiveWideDR = requestedWideDR === undefined
    ? Math.max(0, Math.min(baseWideDR === DRangePriority.Auto ? DRangePriority.Off : baseWideDR, maxWideDR))
    : Math.max(0, Math.min(requestedWideDR, maxWideDR))
  const hasWideDR = effectiveWideDR !== DRangePriority.Off

  if (changes.fileType !== undefined)       set(D185Idx.FileType, changes.fileType)
  if (changes.imageSize !== undefined)      set(D185Idx.ImageSize, changes.imageSize)
  if (changes.imageQuality !== undefined)   set(D185Idx.ImageQuality, changes.imageQuality)
  if (changes.colorSpace !== undefined)     set(D185Idx.ColorSpace, changes.colorSpace)
  if (changes.lensModulationOpt !== undefined) set(D185Idx.LensModulationOpt, changes.lensModulationOpt)

  if (changes.filmSimulation !== undefined) set(D185Idx.FilmSimulation, changes.filmSimulation)
  if (changes.exposureBias !== undefined)   set(D185Idx.ExposureBias, snapExposureBias(changes.exposureBias))

  // D-Range Priority (WideDRange) inhibits DynamicRange (keep original from base)
  // and requires HighlightTone / ShadowTone to be 0 (libfuji d185.c).
  if (changes.wideDRange !== undefined)     set(D185Idx.WideDRange, effectiveWideDR)
  if (!hasWideDR) {
    if (changes.dynamicRange !== undefined) {
      const requestedDR = UI_DR_TO_PRESET[changes.dynamicRange]
      if (requestedDR !== undefined) {
        set(D185Idx.DynamicRange, Math.min(requestedDR, maxDR))
      }
    } else if (baseWideDR !== DRangePriority.Off && baseDR === 0) {
      // Turning DR-P Off on a base profile with DynamicRange=0 needs explicit DR100
      set(D185Idx.DynamicRange, 100)
    }
  }

  // Grain: UI combined value → native flat enum
  if (changes.grainEffect !== undefined)    set(D185Idx.GrainEffect, UI_GRAIN_TO_PRESET[changes.grainEffect] ?? 1)

  // Effects: UI 0/1/2 → native 1-indexed 1/2/3
  if (changes.colorChromeEffect !== undefined) set(D185Idx.ColorChrome, changes.colorChromeEffect + 1)
  if (changes.colorChromeFxBlue !== undefined) set(D185Idx.CCFxBlue, changes.colorChromeFxBlue + 1)
  if (changes.smoothSkinEffect !== undefined)  set(D185Idx.SmoothSkin, changes.smoothSkinEffect + 1)

  if (changes.whiteBalance !== undefined) {
    if (changes.whiteBalance === WBMode.AsShot) {
      set(D185Idx.WBShootCond, WBShootCond.On)
      set(D185Idx.WhiteBalance, WBMode.AsShot)
    } else {
      set(D185Idx.WBShootCond, WBShootCond.Off)
      set(D185Idx.WhiteBalance, changes.whiteBalance)
    }
  }
  if (changes.wbShiftR !== undefined)       set(D185Idx.WBShiftR, Math.max(-9, Math.min(9, Math.round(changes.wbShiftR))))
  if (changes.wbShiftB !== undefined)       set(D185Idx.WBShiftB, Math.max(-9, Math.min(9, Math.round(changes.wbShiftB))))
  if (changes.wbColorTemp !== undefined)    set(D185Idx.WBColorTemp, nearestKelvinPreset(changes.wbColorTemp))

  // Tone & mono params: UI value × 10 → native ×10
  // Highlight/Shadow range is -2.0..+4.0 (0.5 steps on X-Processor 5, whole steps on older bodies);
  // sending -4.0 (-40) in 0xD185 resets both tones to 0 on X-T5 4.32.
  // Monochromatic WC/MG supports ±18 on X-Processor 5 and ±9 on older processors.
  const xp5 = isXProcessor5(baseProfile)
  const maxMono = xp5 ? 18 : 9
  const clampMono = (v: number) => Math.max(-maxMono, Math.min(maxMono, v))

  if (hasWideDR) {
    set(D185Idx.HighlightTone, 0)
    set(D185Idx.ShadowTone, 0)
  } else {
    if (changes.highlightTone !== undefined) set(D185Idx.HighlightTone, encodeTone(changes.highlightTone, xp5))
    if (changes.shadowTone !== undefined)    set(D185Idx.ShadowTone, encodeTone(changes.shadowTone, xp5))
  }
  // Color applies to color sims; Monochromatic WC/MG apply only to tunable B&W sims (excludes Sepia).
  // Zero stale slots when transitioning between Color, Monochrome/Acros, and Sepia.
  if (isMonoTone) {
    set(D185Idx.Color, 0)
    if (changes.monoWC !== undefined) set(D185Idx.BlackImageTone, Math.round(clampMono(changes.monoWC) * 10))
    if (changes.monoMG !== undefined) set(D185Idx.MonochromaticRG, Math.round(clampMono(changes.monoMG) * 10))
  } else if (isNoColor) {
    // Sepia: no Color and no Monochromatic WC/MG toning
    set(D185Idx.Color, 0)
    if (baseWasMonoTone) {
      set(D185Idx.BlackImageTone, 0)
      set(D185Idx.MonochromaticRG, 0)
    }
  } else {
    if (changes.color !== undefined) set(D185Idx.Color, Math.round(changes.color * 10))
    if (baseWasMonoTone) {
      set(D185Idx.BlackImageTone, 0)
      set(D185Idx.MonochromaticRG, 0)
    }
  }
  if (changes.sharpness !== undefined)        set(D185Idx.Sharpness, Math.round(changes.sharpness * 10))
  // NR: proprietary encoding (NOT ×10) — use shared NR_ENCODE lookup
  if (changes.noiseReduction !== undefined) {
    const nrEncoded = NR_ENCODE[changes.noiseReduction]
    if (nrEncoded !== undefined) set(D185Idx.NoiseReduction, nrEncoded)
  }
  if (changes.clarity !== undefined)        set(D185Idx.Clarity, Math.round(changes.clarity * 10))

  return patched
}

