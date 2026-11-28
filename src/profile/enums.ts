// ==========================================================================
// Film Simulations
// ==========================================================================

/** Film simulation values (from rawji, may need adjustment for X-Processor 5) */
export const FilmSim = {
  Provia:       0x01,
  Velvia:       0x02,
  Astia:        0x03,
  ProNegHi:     0x04,
  ProNegStd:    0x05,
  Monochrome:   0x06,
  MonochromeYe: 0x07,
  MonochromeR:  0x08,
  MonochromeG:  0x09,
  Sepia:        0x0A,
  ClassicChrome:0x0B,
  Acros:        0x0C,
  AcrosYe:      0x0D,
  AcrosR:       0x0E,
  AcrosG:       0x0F,
  Eterna:       0x10,
  ClassicNeg:   0x11,
  EternaBleach: 0x12,
  NostalgicNeg: 0x13,
  RealaAce:     0x14,
} as const

/** Film simulations that have no Color adjustment (Monochrome, Acros, and Sepia). */
export const NO_COLOR_SIMS: Set<number> = new Set([
  FilmSim.Monochrome, FilmSim.MonochromeYe, FilmSim.MonochromeR, FilmSim.MonochromeG,
  FilmSim.Sepia, FilmSim.Acros, FilmSim.AcrosYe, FilmSim.AcrosR, FilmSim.AcrosG,
])

/** Film simulations that support Monochromatic WC/MG toning (excludes Sepia). */
export const MONOCHROME_TONE_SIMS: Set<number> = new Set([
  FilmSim.Monochrome, FilmSim.MonochromeYe, FilmSim.MonochromeR, FilmSim.MonochromeG,
  FilmSim.Acros, FilmSim.AcrosYe, FilmSim.AcrosR, FilmSim.AcrosG,
])

/** Alias retained for callers checking whether Color adjustment is disabled. */
export const MONOCHROME_SIMS: Set<number> = NO_COLOR_SIMS

export const FilmSimLabels: Record<number, string> = {
  [FilmSim.Provia]:       'Provia (Standard)',
  [FilmSim.Velvia]:       'Velvia (Vivid)',
  [FilmSim.Astia]:        'Astia (Soft)',
  [FilmSim.ProNegHi]:     'PRO Neg. Hi',
  [FilmSim.ProNegStd]:    'PRO Neg. Std',
  [FilmSim.Monochrome]:   'Monochrome',
  [FilmSim.MonochromeYe]: 'Monochrome + Yellow',
  [FilmSim.MonochromeR]:  'Monochrome + Red',
  [FilmSim.MonochromeG]:  'Monochrome + Green',
  [FilmSim.Sepia]:        'Sepia',
  [FilmSim.ClassicChrome]:'Classic Chrome',
  [FilmSim.Acros]:        'Acros',
  [FilmSim.AcrosYe]:      'Acros + Yellow',
  [FilmSim.AcrosR]:       'Acros + Red',
  [FilmSim.AcrosG]:       'Acros + Green',
  [FilmSim.Eterna]:       'Eterna (Cinema)',
  [FilmSim.EternaBleach]: 'Eterna Bleach Bypass',
  [FilmSim.NostalgicNeg]: 'Nostalgic Neg.',
  [FilmSim.RealaAce]:     'Reala Ace',
  [FilmSim.ClassicNeg]:   'Classic Neg.',
}

// ==========================================================================
// White Balance
// ==========================================================================

export const WBShootCond = {
  On:  1, // As Shot (use RAF EXIF WB)
  Off: 2, // Manual (use WhiteBalance mode)
} as const

/**
 * Exact Kelvin presets honored by Fujifilm cameras in ColorTemp WB mode.
 * Arbitrary Kelvin values (e.g. 6500K) cause the camera to fall back to 2500K.
 */
export const WB_KELVIN_PRESETS: readonly number[] = [
  2500, 2550, 2650, 2700, 2800, 2850, 2950, 3000, 3100, 3200, 3300,
  3400, 3600, 3700, 3800, 4000, 4200, 4300, 4500, 4800, 5000, 5300,
  5600, 5900, 6300, 6700, 7100, 7700, 8300, 9100, 10000,
]

/** Return the index in WB_KELVIN_PRESETS closest to the given Kelvin value. */
export function nearestKelvinIndex(kelvin: number): number {
  let bestIdx = 0
  let bestDiff = Math.abs(WB_KELVIN_PRESETS[0] - kelvin)
  for (let i = 1; i < WB_KELVIN_PRESETS.length; i++) {
    const diff = Math.abs(WB_KELVIN_PRESETS[i] - kelvin)
    if (diff < bestDiff) {
      bestDiff = diff
      bestIdx = i
    }
  }
  return bestIdx
}

/** Snap any Kelvin value to the nearest valid Fuji preset. */
export function nearestKelvinPreset(kelvin: number): number {
  return WB_KELVIN_PRESETS[nearestKelvinIndex(kelvin)]
}

/**
 * Convert an integer 1/3-stop step (-9..+9 for -3..+3 EV) to Fuji's exact
 * millistop code (e.g. +1 → 333, +2 → 667, -2 → -667).
 */
export function evThirdStepToMillistops(thirds: number): number {
  const clamped = Math.max(-9, Math.min(9, Math.round(thirds)))
  return Math.round((clamped / 3) * 1000)
}

/** Snap an arbitrary millistop value to the nearest valid 1/3-stop Fuji code. */
export function snapExposureBias(millistops: number): number {
  return evThirdStepToMillistops(Math.round((millistops / 1000) * 3))
}

export const WBMode = {
  AsShot:           0x0000,
  Auto:             0x0002,
  Daylight:         0x0004,
  Incandescent:     0x0006,
  Underwater:       0x0008,
  Fluorescent1:     0x8001,
  Fluorescent2:     0x8002,
  Fluorescent3:     0x8003,
  Shade:            0x8006,
  ColorTemp:        0x8007,
  Custom1:          0x8008,
  Custom2:          0x8009,
  Custom3:          0x800A,
  AutoWhitePriority:0x8020,  // Auto WB White Priority
  AmbiencePriority: 0x8021,  // Auto WB Ambience Priority (confirmed from preset scan)
} as const

export const WBModeLabels: Record<number, string> = {
  [WBMode.AsShot]:           'As Shot',
  [WBMode.Auto]:             'Auto',
  [WBMode.AutoWhitePriority]:'White Priority',
  [WBMode.AmbiencePriority]: 'Ambience Priority',
  [WBMode.Daylight]:         'Daylight',
  [WBMode.Shade]:            'Shade',
  [WBMode.Fluorescent1]:     'Fluorescent 1',
  [WBMode.Fluorescent2]:     'Fluorescent 2',
  [WBMode.Fluorescent3]:     'Fluorescent 3',
  [WBMode.Incandescent]:     'Incandescent',
  [WBMode.Underwater]:       'Underwater',
  [WBMode.ColorTemp]:        'Color Temperature',
  [WBMode.Custom1]:          'Custom 1',
  [WBMode.Custom2]:          'Custom 2',
  [WBMode.Custom3]:          'Custom 3',
}

// ==========================================================================
// Dynamic Range
// ==========================================================================

export const DynRange = {
  DR100: 0x1,
  DR200: 0x2,
  DR400: 0x3,
} as const

export const DynRangeLabels: Record<number, string> = {
  [DynRange.DR100]: 'DR 100%',
  [DynRange.DR200]: 'DR 200%',
  [DynRange.DR400]: 'DR 400%',
}

// ==========================================================================
// Effects (Off/Weak/Strong triplets)
// ==========================================================================

/**
 * Grain effect — combined strength + size as used in d185 profile.
 * The profile encodes grain as a single value; rawji uses strength only (Off=0, Weak=2, Strong=3).
 * We extend with size variants for full preset fidelity.
 * Encoding: low byte = strength (0=off, 2=weak, 3=strong), high byte = size (0=small, 1=large).
 */
export const GrainEffect = {
  Off:         0x0000,
  WeakSmall:   0x0002,
  StrongSmall: 0x0003,
  WeakLarge:   0x0102,
  StrongLarge: 0x0103,
} as const

/** Grain strength values (low byte of GrainEffect) */
export const GrainStrength = { Off: 0, Weak: 2, Strong: 3 } as const

export const GrainStrengthLabels: Record<number, string> = {
  [GrainStrength.Off]:    'Off',
  [GrainStrength.Weak]:   'Weak',
  [GrainStrength.Strong]: 'Strong',
}

/** Grain size values (high byte of GrainEffect, shifted) */
export const GrainSize = { Small: 0, Large: 1 } as const

export const GrainSizeLabels: Record<number, string> = {
  [GrainSize.Small]: 'Small',
  [GrainSize.Large]: 'Large',
}

/** Smooth skin effect — values need camera testing */
export const SmoothSkin = { Off: 0, Weak: 1, Strong: 2 } as const

export const SmoothSkinLabels: Record<number, string> = {
  [SmoothSkin.Off]:    'Off',
  [SmoothSkin.Weak]:   'Weak',
  [SmoothSkin.Strong]: 'Strong',
}

/** Color Chrome Effect — enhances color depth in saturated areas */
export const ColorChrome = { Off: 0, Weak: 1, Strong: 2 } as const

export const ColorChromeLabels: Record<number, string> = {
  [ColorChrome.Off]:    'Off',
  [ColorChrome.Weak]:   'Weak',
  [ColorChrome.Strong]: 'Strong',
}

/** Color Chrome FX Blue — controls blue tone rendering */
export const ColorChromeFxBlue = { Off: 0, Weak: 1, Strong: 2 } as const

export const ColorChromeFxBlueLabels: Record<number, string> = {
  [ColorChromeFxBlue.Off]:    'Off',
  [ColorChromeFxBlue.Weak]:   'Weak',
  [ColorChromeFxBlue.Strong]: 'Strong',
}

/**
 * D Range Priority (WideDRange) values in d185 (confirmed from libfuji fp.h / data.c).
 * Note: value 3 is HDR800+ (only valid for HDR RAFs), not "Strong".
 */
export const DRangePriority = { Off: 0, Weak: 1, Strong: 2 } as const

export const DRangePriorityLabels: Record<number, string> = {
  [DRangePriority.Off]:    'Off',
  [DRangePriority.Weak]:   'Weak',
  [DRangePriority.Strong]: 'Strong',
}

// ==========================================================================
// Output Format, Size, Quality, and Color Space (d185)
// ==========================================================================

export const FileType = {
  JPEG:   0x07,
  TIFF8:  0x09,
  TIFF16: 0x0B,
  HEIF:   0x12,
} as const

export const FileTypeLabels: Record<number, string> = {
  [FileType.JPEG]:   'JPEG',
  [FileType.TIFF8]:  'TIFF (8-bit)',
  [FileType.TIFF16]: 'TIFF (16-bit)',
  [FileType.HEIF]:   'HEIF',
}

export const ImageSize = {
  L_3x2:  0x07,
  L_16x9: 0x08,
  L_1x1:  0x09,
  M_3x2:  0x04,
  M_16x9: 0x05,
  M_1x1:  0x06,
  S_3x2:  0x01,
  S_16x9: 0x02,
  S_1x1:  0x03,
} as const

export const ImageSizeLabels: Record<number, string> = {
  [ImageSize.L_3x2]:  'L 3:2',
  [ImageSize.L_16x9]: 'L 16:9',
  [ImageSize.L_1x1]:  'L 1:1',
  [ImageSize.M_3x2]:  'M 3:2',
  [ImageSize.M_16x9]: 'M 16:9',
  [ImageSize.M_1x1]:  'M 1:1',
  [ImageSize.S_3x2]:  'S 3:2',
  [ImageSize.S_16x9]: 'S 16:9',
  [ImageSize.S_1x1]:  'S 1:1',
}

export const ImageQuality = {
  Fine:   0x02,
  Normal: 0x03,
} as const

export const ImageQualityLabels: Record<number, string> = {
  [ImageQuality.Fine]:   'Fine',
  [ImageQuality.Normal]: 'Normal',
}

export const ColorSpace = {
  sRGB:     0x01,
  AdobeRGB: 0x02,
} as const

export const ColorSpaceLabels: Record<number, string> = {
  [ColorSpace.sRGB]:     'sRGB',
  [ColorSpace.AdobeRGB]: 'AdobeRGB',
}

export type ImageContainer = 'jpeg' | 'tiff' | 'heif'

export const CONTAINER_INFO: Record<ImageContainer, { ext: string; mime: string; label: string }> = {
  jpeg: { ext: '.jpg',  mime: 'image/jpeg', label: 'JPEG' },
  tiff: { ext: '.tif',  mime: 'image/tiff', label: 'TIFF' },
  heif: { ext: '.heif', mime: 'image/heif', label: 'HEIF' },
}

/** Map a requested d185 FileType enum to its expected ImageContainer. */
export function fileTypeToContainer(fileType?: number): ImageContainer {
  if (fileType === FileType.TIFF8 || fileType === FileType.TIFF16) return 'tiff'
  if (fileType === FileType.HEIF) return 'heif'
  return 'jpeg'
}

// ==========================================================================
// Shared UI ↔ Native/Preset encoding lookup tables (single source of truth)
// ==========================================================================

function invertNumberMap(map: Record<number, number>): Record<number, number> {
  const out: Record<number, number> = {}
  for (const [k, v] of Object.entries(map)) out[v] = Number(k)
  return out
}

/** Encode UI NR value (-4..+4) → Fuji proprietary HighIsoNR encoding. */
export const NR_ENCODE: Record<number, number> = {
  [-4]: 0x8000, [-3]: 0x7000, [-2]: 0x4000, [-1]: 0x3000,
  [0]:  0x2000, [1]:  0x1000, [2]:  0x0000, [3]:  0x6000, [4]: 0x5000,
}
/** Decode Fuji proprietary HighIsoNR encoding → -4..+4 integer. */
export const NR_DECODE: Record<number, number> = invertNumberMap(NR_ENCODE)

/** UI DR enum → preset/d185 raw percentage */
export const UI_DR_TO_PRESET: Record<number, number> = { 1: 100, 2: 200, 3: 400 }
/** Preset/d185 raw percentage → UI DR enum */
export const DR_MAP: Record<number, number> = invertNumberMap(UI_DR_TO_PRESET)

/** UI GrainEffect combined → preset/d185 flat enum */
export const UI_GRAIN_TO_PRESET: Record<number, number> = {
  [GrainEffect.Off]:         1,
  [GrainEffect.WeakSmall]:   2,
  [GrainEffect.StrongSmall]: 3,
  [GrainEffect.WeakLarge]:   4,
  [GrainEffect.StrongLarge]: 5,
}
/** Preset/d185 flat enum → UI GrainEffect combined */
export const GRAIN_MAP: Record<number, number> = invertNumberMap(UI_GRAIN_TO_PRESET)

/** Detect the actual image container returned by the camera via magic bytes. */
export function detectImageContainer(data: Uint8Array): ImageContainer | null {
  if (data.length >= 3 && data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) {
    return 'jpeg'
  }
  if (
    data.length >= 4 &&
    ((data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2A && data[3] === 0x00) ||
     (data[0] === 0x4D && data[1] === 0x4D && data[2] === 0x00 && data[3] === 0x2A))
  ) {
    return 'tiff'
  }
  if (
    data.length >= 8 &&
    data[4] === 0x66 && data[5] === 0x74 && data[6] === 0x79 && data[7] === 0x70
  ) {
    return 'heif'
  }
  return null
}

