/**
 * Translates camera preset properties (D18E-D1A4, 23 slot properties) into UI-compatible values.
 *
 * Preset encoding differs from d185 profile / UI encoding:
 *   Effects:  preset 1/2/3 → UI 0/1/2
 *   Grain:    preset flat enum 1-5 → UI GrainEffect combined value
 *   DynRange: preset raw % 100/200/400 → UI enum 1/2/3
 *   WB:       preset uint16 (read as int16) → mask 0xFFFF
 *   Tone:     preset ×10 → UI integer (÷10)
 */

import type { RawProp } from '../ptp/session.ts'
import {
  DR_MAP,
  FilmSimLabels,
  GRAIN_MAP,
  MONOCHROME_TONE_SIMS,
  NO_COLOR_SIMS,
  NR_DECODE,
  NR_ENCODE,
  UI_GRAIN_TO_PRESET,
  WBMode,
  WBModeLabels,
  WBShootCond,
  clampKelvin,
  decodeSlotDRP,
  encodeSlotDR,
  encodeSlotDRP,
  encodeTone,
  snapExposureBias,
} from './enums.ts'
export { NR_ENCODE, UI_DR_TO_PRESET, UI_GRAIN_TO_PRESET } from './enums.ts'

/** UI-ready values extracted from a camera preset */
export interface PresetUIValues {
  filmSimulation: number
  dynamicRange: number
  grainEffect: number
  smoothSkin: number
  colorChrome: number
  colorChromeFxBlue: number
  whiteBalance: number
  wbShiftR: number
  wbShiftB: number
  wbColorTemp: number
  highlightTone: number
  shadowTone: number
  color: number
  sharpness: number
  noiseReduction: number
  clarity: number
  exposure: number
  dRangePriority: number
  monoWC: number   // Monochromatic Warm/Cool (-18 to +18 on XP5), only for tunable B&W film sims
  monoMG: number   // Monochromatic Magenta/Green (-18 to +18 on XP5), only for tunable B&W film sims
}

/**
 * Frozen snapshot of a preset's state at load time.
 * Created once from camera data, never mutated.
 */
export interface PresetSnapshot {
  readonly name: string
  readonly values: Readonly<PresetUIValues>
}

export const PRESET_DEFAULTS: Readonly<PresetUIValues> = {
  filmSimulation: 0,
  dynamicRange: 0,
  grainEffect: 0,
  smoothSkin: 0,
  colorChrome: 0,
  colorChromeFxBlue: 0,
  whiteBalance: 0,
  wbShiftR: 0,
  wbShiftB: 0,
  wbColorTemp: 6300,
  highlightTone: 0,
  shadowTone: 0,
  color: 0,
  sharpness: 0,
  noiseReduction: 0,
  clarity: 0,
  exposure: 0,
  dRangePriority: 0,
  monoWC: 0,
  monoMG: 0,
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))

/** Sanitize and cap a preset name (max 64 chars). */
export function sanitizePresetName(raw: unknown, fallback = 'Untitled'): string {
  const s = typeof raw === 'string' ? raw.trim().slice(0, 64) : ''
  return s || fallback.trim().slice(0, 64) || 'Untitled'
}

const NUMERIC_RANGES: Array<[keyof PresetUIValues, number, number, 'trunc' | 'round' | 'half']> = [
  ['dynamicRange',      0,   4,  'trunc'],
  ['smoothSkin',        0,   2,  'trunc'],
  ['colorChrome',       0,   2,  'trunc'],
  ['colorChromeFxBlue', 0,   2,  'trunc'],
  ['dRangePriority',    0,   4,  'trunc'],
  ['wbShiftR',         -9,   9,  'round'],
  ['wbShiftB',         -9,   9,  'round'],
  ['highlightTone',    -2,   4,  'half'],
  ['shadowTone',       -2,   4,  'half'],
  ['color',            -4,   4,  'round'],
  ['sharpness',        -4,   4,  'round'],
  ['noiseReduction',   -4,   4,  'round'],
  ['clarity',          -5,   5,  'round'],
  ['monoWC',          -18,  18,  'round'],
  ['monoMG',          -18,  18,  'round'],
]

/** Merge untrusted/partial preset values over PRESET_DEFAULTS and clamp/validate every field. */
export function sanitizePresetValues(raw: Record<string, unknown> | Partial<PresetUIValues> | null | undefined): PresetUIValues {
  const v: PresetUIValues = { ...PRESET_DEFAULTS }
  if (!raw || typeof raw !== 'object') return v
  const src = raw as Record<string, unknown>
  const num = (key: keyof PresetUIValues): number | null => {
    const val = src[key]
    return typeof val === 'number' && Number.isFinite(val) ? val : null
  }

  for (const [key, min, max, mode] of NUMERIC_RANGES) {
    const val = num(key)
    if (val === null) continue
    const rounded = mode === 'trunc' ? Math.trunc(val)
      : mode === 'half' ? Math.round(val * 2) / 2
      : Math.round(val)
    v[key] = clamp(rounded, min, max)
  }

  const filmSim = num('filmSimulation')
  if (filmSim !== null) {
    const t = Math.trunc(filmSim)
    if (t === 0 || t in FilmSimLabels) v.filmSimulation = t
  }
  const wb = num('whiteBalance')
  if (wb !== null) {
    const t = Math.trunc(wb)
    if (t in WBModeLabels) v.whiteBalance = t
  }
  const grain = num('grainEffect')
  if (grain !== null) {
    const t = Math.trunc(grain)
    if (t in UI_GRAIN_TO_PRESET) v.grainEffect = t
  }
  const ct = num('wbColorTemp')
  if (ct !== null && ct > 0) v.wbColorTemp = clampKelvin(ct)
  const exp = num('exposure')
  if (exp !== null) v.exposure = snapExposureBias(Math.round(clamp(exp, -3, 3) * 1000)) / 1000

  return v
}

/** Get a property value by ID from a settings array, or null */
function prop(settings: RawProp[], id: number): number | null {
  const p = settings.find(s => s.id === id)
  if (!p || typeof p.value !== 'number') return null
  return p.value
}

/** Decode a ×10-encoded tone value, treating 0x8000 / -32768 as sentinel → 0. */
function decodeTone(raw: number): number {
  if (raw === 0x8000 || raw === -32768) return 0
  return raw / 10
}

function decodeNR(raw: number): number {
  // raw comes as int16 from decodePropValue: 0x8000 → -32768, 0x7000 → 28672, etc.
  const u16 = raw & 0xFFFF
  return NR_DECODE[u16] ?? 0
}

/** Translate camera preset settings to UI-compatible values */
export function translatePresetToUI(settings: RawProp[]): PresetUIValues {
  const v = { ...PRESET_DEFAULTS }

  const filmSim = prop(settings, 0xD192)
  if (filmSim !== null) v.filmSimulation = filmSim

  const dr = prop(settings, 0xD190)
  if (dr !== null) v.dynamicRange = DR_MAP[dr & 0xFFFF] ?? 0

  const drp = prop(settings, 0xD191)
  if (drp !== null) v.dRangePriority = decodeSlotDRP(drp)

  const grain = prop(settings, 0xD195)
  if (grain !== null) v.grainEffect = GRAIN_MAP[grain & 0xFFFF] ?? 0

  // Effects: preset 1=Off,2=Weak,3=Strong → UI 0/1/2
  const skin = prop(settings, 0xD198)
  if (skin !== null) v.smoothSkin = Math.max(0, skin - 1)

  const cc = prop(settings, 0xD196)
  if (cc !== null) v.colorChrome = Math.max(0, cc - 1)

  const ccBlue = prop(settings, 0xD197)
  if (ccBlue !== null) v.colorChromeFxBlue = Math.max(0, ccBlue - 1)

  // D193/D194: Monochromatic WC/MG — ×10 encoding, only for tunable B&W film sims (excludes Sepia)
  if (MONOCHROME_TONE_SIMS.has(v.filmSimulation)) {
    const monoWC = prop(settings, 0xD193)
    if (monoWC !== null) v.monoWC = monoWC / 10

    const monoMG = prop(settings, 0xD194)
    if (monoMG !== null) v.monoMG = monoMG / 10
  }

  // WB: mask to uint16 (read as int16 by decodePropValue)
  const wb = prop(settings, 0xD199)
  if (wb !== null) v.whiteBalance = wb & 0xFFFF

  const wbR = prop(settings, 0xD19A)
  if (wbR !== null) v.wbShiftR = wbR

  const wbB = prop(settings, 0xD19B)
  if (wbB !== null) v.wbShiftB = wbB

  const ct = prop(settings, 0xD19C)
  if (ct !== null && ct > 0) v.wbColorTemp = clampKelvin(ct)

  // ×10 tone params → half-step/integer (0x8000 sentinel = use default; Highlight/Shadow valid -2.0..+4.0)
  const ht = prop(settings, 0xD19D)
  if (ht !== null) v.highlightTone = clamp(decodeTone(ht), -2, 4)

  const st = prop(settings, 0xD19E)
  if (st !== null) v.shadowTone = clamp(decodeTone(st), -2, 4)

  const col = prop(settings, 0xD19F)
  if (col !== null) v.color = decodeTone(col)

  const shp = prop(settings, 0xD1A0)
  if (shp !== null) v.sharpness = decodeTone(shp)

  const nr = prop(settings, 0xD1A1)
  if (nr !== null) v.noiseReduction = decodeNR(nr)

  const cla = prop(settings, 0xD1A2)
  if (cla !== null) v.clarity = decodeTone(cla)

  return v
}

/** Create a frozen snapshot from preset data. The returned object is deeply immutable. */
export function createSnapshot(name: string, settings: RawProp[]): PresetSnapshot {
  const values = translatePresetToUI(settings)
  return Object.freeze({ name, values: Object.freeze(values) })
}

// ==========================================================================
// d185 profile → PresetUIValues bridge
// ==========================================================================

import { packU16, packI16 } from '../util/binary.ts'
import { D185Idx, readD185Param } from './d185.ts'

/**
 * Extract PresetUIValues from the camera's d185 base profile.
 *
 * Reads parameters starting at fixed offset 0x201 using D185Idx.
 * Truncated profiles returned by cameras safely default missing slots to 0.
 */
export function cameraProfileToUIValues(profileData: Uint8Array): PresetUIValues {
  const p = (idx: number) => readD185Param(profileData, idx)

  // DR: raw percentage → enum (same as preset encoding)
  const drRaw = p(D185Idx.DynamicRange)

  // Effects: 1-indexed → 0-indexed (same as preset encoding)
  const filmSim = p(D185Idx.FilmSimulation)
  const isMonoTone = MONOCHROME_TONE_SIMS.has(filmSim)
  const cc = p(D185Idx.ColorChrome)
  const skin = p(D185Idx.SmoothSkin)
  const ccBlue = p(D185Idx.CCFxBlue)
  const wbShootCond = p(D185Idx.WBShootCond)
  const wbRaw = p(D185Idx.WhiteBalance) & 0xFFFF
  const wbMode = wbShootCond === WBShootCond.Off && wbRaw in WBModeLabels
    ? wbRaw
    : WBMode.AsShot
  const wbTempRaw = p(D185Idx.WBColorTemp)

  const decodeMonoShift = (raw: number): number => {
    const v = decodeTone(raw)
    return Math.abs(v) <= 18 ? v : 0
  }

  return {
    filmSimulation:    filmSim,
    dynamicRange:      DR_MAP[drRaw & 0xFFFF] ?? 0,
    grainEffect:       GRAIN_MAP[p(D185Idx.GrainEffect) & 0xFFFF] ?? 0,
    smoothSkin:        Math.max(0, skin - 1),
    colorChrome:       Math.max(0, cc - 1),
    colorChromeFxBlue: Math.max(0, ccBlue - 1),
    whiteBalance:      wbMode,
    wbShiftR:          clamp(p(D185Idx.WBShiftR), -9, 9),
    wbShiftB:          clamp(p(D185Idx.WBShiftB), -9, 9),
    wbColorTemp:       wbTempRaw > 0 ? clampKelvin(wbTempRaw) : 6300,
    highlightTone:     clamp(decodeTone(p(D185Idx.HighlightTone)), -2, 4),
    shadowTone:        clamp(decodeTone(p(D185Idx.ShadowTone)), -2, 4),
    color:             decodeTone(p(D185Idx.Color)),
    sharpness:         decodeTone(p(D185Idx.Sharpness)),
    noiseReduction:    decodeNR(p(D185Idx.NoiseReduction)),
    clarity:           decodeTone(p(D185Idx.Clarity)),
    exposure:          snapExposureBias(p(D185Idx.ExposureBias)) / 1000,
    dRangePriority:    p(D185Idx.WideDRange),
    monoWC:            isMonoTone ? decodeMonoShift(p(D185Idx.BlackImageTone)) : 0,
    monoMG:            isMonoTone ? decodeMonoShift(p(D185Idx.MonochromaticRG)) : 0,
  }
}

// ==========================================================================
// Reverse translation: UI values → camera preset properties (for writing)
// ==========================================================================

/** Observed fallback default for unencoded slot properties. */
const UNKNOWN_DEFAULTS: Record<number, number> = {
  0xD1A1: 0x4000, // HighIsoNR = -2 (Fuji proprietary encoding)
}

/**
 * Reverse-translate UI values to camera preset properties (C1–C7 slot look block).
 *
 * Returns a RawProp[] ready for writing.
 * - Never writes D18E/D18F/D1A3/D1A4 (camera image/LMO/colorspace prefs) or D1A5 (live image size).
 * - Writes D192 (FilmSim) and D191 (D-Range Priority) BEFORE D190 (DR) and D19D/D19E (Tones),
 *   skipping D190/D19D/D19E when D191 !== 0 because the camera locks them with 0x201C.
 * - Conditional properties (D193/D194, D19C, D19F) are omitted when invalid for the mode.
 */
export function translateUIToPresetProps(
  values: Readonly<PresetUIValues>,
  base?: RawProp[],
): RawProp[] {
  const baseMap = new Map(base?.map(p => [p.id, p]) ?? [])

  /** Get bytes for a property: use computed value, fall back to base, then default. */
  function makeRaw(propId: number, computedBytes?: Uint8Array): RawProp {
    const bytes = computedBytes
      ?? baseMap.get(propId)?.bytes
      ?? packU16(UNKNOWN_DEFAULTS[propId] ?? 0)
    const name = '' // name not needed for writing
    return { id: propId, name, bytes, value: 0 }
  }

  const props: RawProp[] = []
  const isNoColor = NO_COLOR_SIMS.has(values.filmSimulation)
  const isMonoTone = MONOCHROME_TONE_SIMS.has(values.filmSimulation)
  // Slot D191 supports 0=Off, 1=Weak, 2=Strong, 0x8000=Auto (clamps HDR800+ Plus=3 → Strong=2)
  const drpWire = encodeSlotDRP(values.dRangePriority)

  // D192: FilmSimulation first (gates color/mono properties)
  props.push(makeRaw(0xD192, packU16(values.filmSimulation || 1)))

  // D191: D-Range Priority BEFORE D190/D19D/D19E (non-zero locks DR and tones on camera)
  props.push(makeRaw(0xD191, packU16(drpWire)))

  // D190: DynamicRange% (100/200/400 or 0xFFFF=Auto) — only writable while D-Range Priority is Off
  if (drpWire === 0) {
    props.push(makeRaw(0xD190, packU16(encodeSlotDR(values.dynamicRange))))
  }

  // D193-D194: Monochromatic WC/MG — ×10 encoding (-180..+180 incl. 0)
  // Only valid for tunable monochrome film sims (Acros/Monochrome; excludes Color and Sepia)
  if (isMonoTone) {
    const wc = Math.round(clamp(values.monoWC, -18, 18)) * 10
    const mg = Math.round(clamp(values.monoMG, -18, 18)) * 10
    props.push(makeRaw(0xD193, packI16(wc)))
    props.push(makeRaw(0xD194, packI16(mg)))
  }

  // D195: GrainEffect (flat enum 1..5; never write 0, 6, or 7)
  props.push(makeRaw(0xD195, packU16(UI_GRAIN_TO_PRESET[values.grainEffect] ?? 1)))

  // D196: ColorChrome (1-indexed)
  props.push(makeRaw(0xD196, packU16(values.colorChrome + 1)))

  // D197: ColorChromeFxBlue (1-indexed)
  props.push(makeRaw(0xD197, packU16(values.colorChromeFxBlue + 1)))

  // D198: SmoothSkin (1-indexed)
  props.push(makeRaw(0xD198, packU16(values.smoothSkin + 1)))

  // D199: WhiteBalance
  props.push(makeRaw(0xD199, packU16(values.whiteBalance)))

  // D19C: WB Color Temp (K) — must be written RIGHT AFTER D199 and BEFORE D19A/D19B
  // (writing D19C resets D19A/D19B to 0/0). Accepts arbitrary Kelvin in 2500–10000K.
  if (values.whiteBalance === WBMode.ColorTemp && values.wbColorTemp > 0) {
    props.push(makeRaw(0xD19C, packU16(clampKelvin(values.wbColorTemp))))
  }

  // D19A-D19B: WB Shift R/B (after D19C; strictly ±9)
  props.push(makeRaw(0xD19A, packI16(clamp(Math.round(values.wbShiftR), -9, 9))))
  props.push(makeRaw(0xD19B, packI16(clamp(Math.round(values.wbShiftB), -9, 9))))

  // D19D-D19E: Highlight/Shadow tones (×10, -2.0..+4.0 in 0.5 steps) — only writable while D-Range Priority is Off
  if (drpWire === 0) {
    props.push(makeRaw(0xD19D, packI16(encodeTone(values.highlightTone, true))))
    props.push(makeRaw(0xD19E, packI16(encodeTone(values.shadowTone, true))))
  }

  // D19F: Color×10 — only include for color film sims (excludes Monochrome/Acros/Sepia)
  if (!isNoColor) {
    props.push(makeRaw(0xD19F, packI16(Math.round(clamp(values.color, -4, 4) * 10))))
  }

  props.push(makeRaw(0xD1A0, packI16(Math.round(clamp(values.sharpness, -4, 4) * 10))))

  // D1A1: HighIsoNR — Fuji proprietary encoding (NOT ×10, NOT linear).
  {
    const encoded = NR_ENCODE[values.noiseReduction]
    if (encoded !== undefined) {
      props.push(makeRaw(0xD1A1, packU16(encoded)))
    } else {
      props.push(makeRaw(0xD1A1)) // fallback to base raw bytes
    }
  }

  // D1A2: Clarity (×10)
  props.push(makeRaw(0xD1A2, packI16(Math.round(clamp(values.clarity, -5, 5) * 10))))

  return props
}
