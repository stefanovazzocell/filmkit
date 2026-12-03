/**
 * USB Write Qualification Bar (`fuji qualify-usb`).
 *
 * Byte-for-byte behavioral port of FujiKit v0.2.2's `USBQualification.swift`, `FujiCamera.swift`
 * (slot read/write/restore), `SlotEncoder.swift`, `SlotBackup.swift`, and `CameraCompatibility.swift`:
 *   1. Admit check (exact firmware, serial number, D18C slot editing, verified gate).
 *   2. Fresh backup of every existing custom slot (C1–C7, or fewer on smaller bodies),
 *      durably passed to `keepBackup` before anything is written.
 *   3. Write `DialIn Test` look into the body's last custom slot only and read back a fresh snapshot.
 *      With `full: true`, also write and read back every film simulation, white balance, grain,
 *      and color chrome value into that slot (`record.coverage`).
 *   4. Restore the target slot from the session backup (including D-Range Priority and hidden
 *      monochrome color props) and compare all slots byte-for-byte.
 *   5. Emit a `dialin.camera-hardware-evidence.v1` record (outcomes only, no serial or slot bytes).
 */

import {
  DR_MAP,
  FilmSim,
  GRAIN_MAP,
  GrainEffect,
  MONOCHROME_TONE_SIMS,
  NR_ENCODE,
  NR_DECODE,
  UI_GRAIN_TO_PRESET,
  WBMode,
  clampKelvin,
  decodeSlotDRP,
  encodeSlotDR,
  encodeSlotDRP,
  encodeTone,
  isSlotGrainOff,
} from '../profile/enums.ts'
import { packI16, packPTPString, packU16, parsePTPStringRaw } from '../util/binary.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import type { DeviceInfo } from './session.ts'

// ==========================================================================
// Constants & Public Types
// ==========================================================================

export const QUALIFY_FLAG = '--qualify-unverified-firmware'
/** Default slot on a seven-slot body; the bar targets the body's last existing slot. */
export const QUALIFY_SLOT = 7
export const EVIDENCE_SCHEMA = 'dialin.camera-hardware-evidence.v1'

export const USB_VERIFIED_FIRMWARE: Record<string, ReadonlySet<string>> = {
  X100VI: new Set(['1.10']),
}

/**
 * Custom slot counts known from hardware evidence (`CameraCompatibility.knownSlotCounts`).
 * For these bodies, answering for fewer slots is treated as a fault rather than a smaller body.
 */
export const KNOWN_SLOT_COUNTS: Record<string, number> = {
  X100VI: 7,
  XT5: 7,
}

export function knownSlotCount(model: string | null | undefined): number | null {
  return KNOWN_SLOT_COUNTS[modelKey(model)] ?? null
}

/** Fujifilm slot-block & control property codes (`FujiCodes.swift`). */
export const SlotProp = {
  Slot: 0xD18C,
  Name: 0xD18D,
  ImageSize: 0xD18E,
  ImageQuality: 0xD18F,
  DynamicRange: 0xD190,
  DRangePriority: 0xD191,
  FilmSimulation: 0xD192,
  MonoWarmCool: 0xD193,
  MonoMagentaGreen: 0xD194,
  Grain: 0xD195,
  ColorChrome: 0xD196,
  ColorChromeFxBlue: 0xD197,
  SmoothSkin: 0xD198,
  WhiteBalance: 0xD199,
  WBShiftR: 0xD19A,
  WBShiftB: 0xD19B,
  ColorTemperature: 0xD19C,
  Highlight: 0xD19D,
  Shadow: 0xD19E,
  Color: 0xD19F,
  Sharpness: 0xD1A0,
  HighISONR: 0xD1A1,
  Clarity: 0xD1A2,
  LensModulationOptimiser: 0xD1A3,
  ColorSpace: 0xD1A4,
  LiveImageSize: 0xD1A5,
} as const

export const SLOT_BLOCK_START = 0xD18E
export const SLOT_BLOCK_END = 0xD1A4

/** `SlotEncoder.writeOrder` (`SlotEncoder.swift`). */
export const WRITE_ORDER: readonly number[] = [
  SlotProp.FilmSimulation,
  SlotProp.DRangePriority,
  SlotProp.DynamicRange,
  SlotProp.Grain,
  SlotProp.ColorChrome,
  SlotProp.ColorChromeFxBlue,
  SlotProp.SmoothSkin,
  SlotProp.WhiteBalance,
  SlotProp.ColorTemperature,
  SlotProp.WBShiftR,
  SlotProp.WBShiftB,
  SlotProp.Highlight,
  SlotProp.Shadow,
  SlotProp.Color,
  SlotProp.Sharpness,
  SlotProp.HighISONR,
  SlotProp.Clarity,
]

export const COLOR_ONLY_PROPS: ReadonlySet<number> = new Set([
  SlotProp.ColorChrome,
  SlotProp.ColorChromeFxBlue,
  SlotProp.WBShiftR,
  SlotProp.WBShiftB,
  SlotProp.Color,
])

/** All monochrome film simulations (including Sepia), matching `FujiFilmSim.monochromeCodes`. */
export const MONOCHROME_SIM_CODES: ReadonlySet<number> = new Set([
  FilmSim.Monochrome,
  FilmSim.MonochromeYe,
  FilmSim.MonochromeR,
  FilmSim.MonochromeG,
  FilmSim.Sepia,
  FilmSim.Acros,
  FilmSim.AcrosYe,
  FilmSim.AcrosR,
  FilmSim.AcrosG,
])

const UNKNOWN_DEFAULTS: Record<number, number> = {
  [SlotProp.HighISONR]: 0x4000,
}

const REJECT_HINT: Record<number, string> = {
  [SlotProp.Clarity]: 'clarity skipped (camera must be in single-shot drive mode)',
  [SlotProp.HighISONR]: 'high-ISO NR not stored in slots',
}

const PROP_LABELS: Record<number, string> = {
  [SlotProp.Slot]: 'slot',
  [SlotProp.Name]: 'name',
  [SlotProp.ImageSize]: 'image size',
  [SlotProp.ImageQuality]: 'image quality',
  [SlotProp.DynamicRange]: 'DR',
  [SlotProp.DRangePriority]: 'D-Range Priority',
  [SlotProp.FilmSimulation]: 'film sim',
  [SlotProp.MonoWarmCool]: 'mono WC',
  [SlotProp.MonoMagentaGreen]: 'mono MG',
  [SlotProp.Grain]: 'grain',
  [SlotProp.ColorChrome]: 'color chrome',
  [SlotProp.ColorChromeFxBlue]: 'CC FX blue',
  [SlotProp.SmoothSkin]: 'smooth skin',
  [SlotProp.WhiteBalance]: 'WB',
  [SlotProp.WBShiftR]: 'WB shift R',
  [SlotProp.WBShiftB]: 'WB shift B',
  [SlotProp.ColorTemperature]: 'Kelvin',
  [SlotProp.Highlight]: 'highlight',
  [SlotProp.Shadow]: 'shadow',
  [SlotProp.Color]: 'color',
  [SlotProp.Sharpness]: 'sharpness',
  [SlotProp.HighISONR]: 'NR',
  [SlotProp.Clarity]: 'clarity',
  [SlotProp.LensModulationOptimiser]: 'LMO',
  [SlotProp.ColorSpace]: 'color space',
  [SlotProp.LiveImageSize]: 'live image size',
}

export interface QualifyLook {
  name: string
  values: PresetUIValues
}

/** `USBQualification.testLook` (`USBQualification.swift`). */
export const QUALIFY_TEST_LOOK: QualifyLook = {
  name: 'DialIn Test',
  values: {
    filmSimulation: FilmSim.ClassicChrome,
    dynamicRange: 1, // DR100
    grainEffect: GrainEffect.WeakSmall,
    smoothSkin: 0,
    colorChrome: 1, // Weak
    colorChromeFxBlue: 0, // Off
    whiteBalance: WBMode.Daylight,
    wbShiftR: 2,
    wbShiftB: -3,
    wbColorTemp: 0,
    highlightTone: -0.5,
    shadowTone: 1,
    color: 1,
    sharpness: -1,
    noiseReduction: -2,
    clarity: 0,
    exposure: 0,
    dRangePriority: 0,
    monoWC: 0,
    monoMG: 0,
  },
}

export interface QualifyCameraIO {
  getDeviceInfo(): Promise<DeviceInfo>
  /** GetDevicePropValue: returns raw bytes on OK & non-empty, null on non-OK/empty, THROWS on transport error. */
  readProp(propId: number): Promise<Uint8Array | null>
  /** SetDevicePropValue: returns true on OK, false on non-OK, THROWS on transport error. */
  writeProp(propId: number, bytes: Uint8Array): Promise<boolean>
}

export interface QualifyTiming {
  slotSettleMs: number
  writeGapMs: number
}

export const CAMERA_QUALIFY_TIMING: QualifyTiming = { slotSettleMs: 100, writeGapMs: 20 }
export const IMMEDIATE_QUALIFY_TIMING: QualifyTiming = { slotSettleMs: 0, writeGapMs: 0 }

export interface SlotSnapshotProp {
  id: number
  hex: string
}

export interface SlotSnapshot {
  slot: number
  name: string
  props: SlotSnapshotProp[]
}

export interface SlotBackup {
  model: string
  at: string
  serial?: string
  firmware?: string
  slots: SlotSnapshot[]
}

export interface RawSlotProp {
  id: number
  bytes: Uint8Array
}

export interface PropWrite {
  propID: number
  bytes: Uint8Array
}

export interface SlotWriteReport {
  slot: number
  name: string
  written: PropWrite[]
  attempted: number
  rejected: string[]
  mismatched: string[]
  hints: string[]
}

export type USBQualifyCheckResult = 'passed' | 'failed' | 'not_run'

export interface USBQualifyCheck {
  result: USBQualifyCheckResult
  detail: string
}

export interface USBQualifyChecks {
  write: USBQualifyCheck
  readback: USBQualifyCheck
  exact_restore: USBQualifyCheck
  restart_persistence: USBQualifyCheck
}

export type USBQualifyResult =
  | 'passed_current_session'
  | 'restart_pending'
  | 'qualified'
  | 'not_qualified'

export interface USBQualifyCoverageGroup {
  passed: string[]
  failed: string[]
}

export interface USBQualifyCoverage {
  result: USBQualifyCheckResult
  film_simulations: USBQualifyCoverageGroup
  white_balances: USBQualifyCoverageGroup
  grain: USBQualifyCoverageGroup
  color_chrome: USBQualifyCoverageGroup
  color_chrome_fx_blue: USBQualifyCoverageGroup
  skipped: string[]
}

export interface USBQualifyRecord {
  schema_version: typeof EVIDENCE_SCHEMA
  profile: string
  model: string
  firmware: string
  transport: 'usb'
  tool: string
  host: string
  date: string
  supervised: boolean
  operator: string
  backup_before_write: boolean
  backup_sha256: string
  target: string
  test_look: string
  verified_before_run: boolean
  result: USBQualifyResult
  checks: USBQualifyChecks
  restart_probe_sha256?: string
  coverage?: USBQualifyCoverage
  not_covered: string[]
  private_material: string
  next: string
}

export interface USBQualifyOutcome {
  record: USBQualifyRecord
  backup: SlotBackup
  backupJson: string
  ok: boolean
}

export interface USBQualifyOptions {
  qualifyUnverifiedFirmware: boolean
  host: string
  date?: string
  look?: QualifyLook
  full?: boolean
  timing?: QualifyTiming
  keepBackup: (backup: SlotBackup, backupJson: string) => void | Promise<void>
  log?: (msg: string) => void
}

export interface USBRestartCheckOptions {
  record: USBQualifyRecord
  backup: SlotBackup
  backupJson: string
  qualifyUnverifiedFirmware: boolean
  look?: QualifyLook
  timing?: QualifyTiming
  log?: (msg: string) => void
}

// ==========================================================================
// Identity, Formatting & Binary Helpers
// ==========================================================================

export function modelKey(raw: string | null | undefined): string {
  let text = (raw ?? '').trim().toUpperCase()
  if (text.startsWith('FUJIFILM')) {
    text = text.slice('FUJIFILM'.length)
  }
  return text.replace(/[\s-]/g, '')
}

export function normalizeFirmware(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = raw.trim().match(/^(?:ver\s*)?(\d+)\.(\d+)$/i)
  if (!m) return null
  const major = Number.parseInt(m[1], 10)
  if (!Number.isFinite(major)) return null
  return `${major}.${m[2]}`
}

export function readOnlyNotice(firmware: string | null | undefined): string {
  const shown = normalizeFirmware(firmware) ?? `"${(firmware ?? '').trim()}"`
  return `firmware ${shown} is not verified for writes; read-only`
}

export function hex16(v: number): string {
  return '0x' + v.toString(16)
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0')
  }
  return out
}

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim()
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) return null
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function bytesEqual(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b) return a === b
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function fileSafe(s: string): string {
  return s.replace(/[^a-zA-Z0-9-]/g, '')
}

export function formatFileStamp(date = new Date()): string {
  return date.toISOString().slice(0, 19).replace(/[:T]/g, '-')
}

export function detectHostString(): string {
  if (typeof navigator === 'undefined') return 'WebUSB browser'
  const ua = navigator.userAgent || ''
  let os = 'Browser'
  if (ua.includes('Mac OS X') || ua.includes('Macintosh')) os = 'macOS'
  else if (ua.includes('Windows')) os = 'Windows'
  else if (ua.includes('CrOS')) os = 'ChromeOS'
  else if (ua.includes('Linux')) os = 'Linux'
  return `${os} (WebUSB)`
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer)
  return bytesToHex(new Uint8Array(digest))
}

function sortKeysDeep(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(sortKeysDeep)
  if (val !== null && typeof val === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      const v = (val as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = sortKeysDeep(v)
    }
    return out
  }
  return val
}

/** Pretty-print evidence record with sorted keys and 2-space indent, matching Swift JSONEncoder. */
export function formatEvidenceJson(record: USBQualifyRecord): string {
  return JSON.stringify(sortKeysDeep(record), null, 2)
}

export function slotNameSafe(name: string, maxLen = 14): string {
  const nfkd = name.normalize('NFKD')
  let ascii = ''
  for (let i = 0; i < nfkd.length; i++) {
    const code = nfkd.charCodeAt(i)
    if (code >= 0x20 && code <= 0x7E) ascii += nfkd[i]
  }
  const cut = ascii.trim().slice(0, Math.max(1, maxLen))
  return cut || 'AI Look'
}

// ==========================================================================
// Slot Snapshot Decoding / Encoding (FujiKit PresetValues + SlotEncoder)
// ==========================================================================

function snapshotToRawProps(snapshot: SlotSnapshot): RawSlotProp[] {
  const out: RawSlotProp[] = []
  for (const p of snapshot.props) {
    if (!Number.isInteger(p.id) || p.id < 0 || p.id > 0xFFFF) continue
    const bytes = hexToBytes(p.hex)
    if (!bytes) continue
    out.push({ id: p.id, bytes })
  }
  return out
}

function readInt16LE(bytes: Uint8Array): number | null {
  if (bytes.length < 2) return null
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt16(0, true)
}

function decodeTone(raw: number): number {
  return raw === 0x8000 || raw === -32768 ? 0 : raw / 10
}

/** Port of `PresetValues.init(props:)` (`PresetValues.swift`). Keeps raw Kelvin without snapping. */
export function decodeSlotValues(rawProps: RawSlotProp[]): PresetUIValues {
  const map = new Map<number, number>()
  for (const p of rawProps) {
    const val = readInt16LE(p.bytes)
    if (val !== null) map.set(p.id, val)
  }

  const filmSimulation = map.get(SlotProp.FilmSimulation) ?? 0
  const isMonoTone = MONOCHROME_TONE_SIMS.has(filmSimulation)
  const drRaw = map.get(SlotProp.DynamicRange)
  const drpRaw = map.get(SlotProp.DRangePriority)
  const grainRaw = map.get(SlotProp.Grain)
  const ccRaw = map.get(SlotProp.ColorChrome)
  const ccBlueRaw = map.get(SlotProp.ColorChromeFxBlue)
  const skinRaw = map.get(SlotProp.SmoothSkin)
  const wbRaw = map.get(SlotProp.WhiteBalance)
  const ctRaw = map.get(SlotProp.ColorTemperature)
  const nrRaw = map.get(SlotProp.HighISONR)
  const clampTone = (v: number) => Math.max(-2, Math.min(4, v))

  return {
    filmSimulation,
    dynamicRange: drRaw !== undefined ? (DR_MAP[drRaw & 0xFFFF] ?? 0) : 0,
    grainEffect: grainRaw !== undefined ? (GRAIN_MAP[grainRaw & 0xFFFF] ?? 0) : 0,
    smoothSkin: skinRaw !== undefined ? Math.max(0, skinRaw - 1) : 0,
    colorChrome: ccRaw !== undefined ? Math.max(0, ccRaw - 1) : 0,
    colorChromeFxBlue: ccBlueRaw !== undefined ? Math.max(0, ccBlueRaw - 1) : 0,
    whiteBalance: wbRaw !== undefined ? (wbRaw & 0xFFFF) : 0,
    wbShiftR: map.get(SlotProp.WBShiftR) ?? 0,
    wbShiftB: map.get(SlotProp.WBShiftB) ?? 0,
    wbColorTemp: ctRaw !== undefined && ctRaw > 0 ? clampKelvin(ctRaw & 0xFFFF) : 6500,
    highlightTone: map.has(SlotProp.Highlight) ? clampTone(decodeTone(map.get(SlotProp.Highlight)!)) : 0,
    shadowTone: map.has(SlotProp.Shadow) ? clampTone(decodeTone(map.get(SlotProp.Shadow)!)) : 0,
    color: map.has(SlotProp.Color) ? decodeTone(map.get(SlotProp.Color)!) : 0,
    sharpness: map.has(SlotProp.Sharpness) ? decodeTone(map.get(SlotProp.Sharpness)!) : 0,
    noiseReduction: nrRaw !== undefined ? (NR_DECODE[nrRaw & 0xFFFF] ?? 0) : 0,
    clarity: map.has(SlotProp.Clarity) ? decodeTone(map.get(SlotProp.Clarity)!) : 0,
    exposure: 0,
    dRangePriority: drpRaw !== undefined ? decodeSlotDRP(drpRaw) : 0,
    monoWC: isMonoTone && map.has(SlotProp.MonoWarmCool) ? map.get(SlotProp.MonoWarmCool)! / 10 : 0,
    monoMG: isMonoTone && map.has(SlotProp.MonoMagentaGreen) ? map.get(SlotProp.MonoMagentaGreen)! / 10 : 0,
  }
}

/** Port of `SlotEncoder.writes(for:base:)` (`SlotEncoder.swift`). */
export function encodeSlotWrites(
  values: PresetUIValues,
  base: RawSlotProp[] = [],
  options?: { unlockDrpForRestore?: boolean },
): PropWrite[] {
  const baseMap = new Map<number, Uint8Array>()
  for (const p of base) baseMap.set(p.id, p.bytes)

  const make = (id: number, computed?: Uint8Array): Uint8Array =>
    computed ?? baseMap.get(id) ?? packU16(UNKNOWN_DEFAULTS[id] ?? 0)

  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
  const mono = MONOCHROME_SIM_CODES.has(values.filmSimulation)
  const drpWire = options?.unlockDrpForRestore ? 0 : encodeSlotDRP(values.dRangePriority)
  const encoded = new Map<number, Uint8Array>()

  encoded.set(SlotProp.FilmSimulation, make(SlotProp.FilmSimulation, packU16(values.filmSimulation !== 0 ? values.filmSimulation : 1)))
  encoded.set(SlotProp.DRangePriority, packU16(drpWire))
  if (drpWire === 0) {
    encoded.set(SlotProp.DynamicRange, make(SlotProp.DynamicRange, packU16(encodeSlotDR(values.dynamicRange))))
  }
  encoded.set(SlotProp.Grain, make(SlotProp.Grain, packU16(UI_GRAIN_TO_PRESET[values.grainEffect] ?? 1)))
  encoded.set(SlotProp.ColorChrome, make(SlotProp.ColorChrome, packU16(values.colorChrome + 1)))
  encoded.set(SlotProp.ColorChromeFxBlue, make(SlotProp.ColorChromeFxBlue, packU16(values.colorChromeFxBlue + 1)))
  encoded.set(SlotProp.SmoothSkin, make(SlotProp.SmoothSkin, packU16(values.smoothSkin + 1)))
  encoded.set(SlotProp.WhiteBalance, make(SlotProp.WhiteBalance, packU16(values.whiteBalance)))
  if (values.whiteBalance === WBMode.ColorTemp && values.wbColorTemp > 0) {
    encoded.set(SlotProp.ColorTemperature, make(SlotProp.ColorTemperature, packU16(clampKelvin(values.wbColorTemp))))
  }
  encoded.set(SlotProp.WBShiftR, make(SlotProp.WBShiftR, packI16(clamp(Math.round(values.wbShiftR), -9, 9))))
  encoded.set(SlotProp.WBShiftB, make(SlotProp.WBShiftB, packI16(clamp(Math.round(values.wbShiftB), -9, 9))))
  if (drpWire === 0) {
    encoded.set(SlotProp.Highlight, make(SlotProp.Highlight, packI16(encodeTone(values.highlightTone, true))))
    encoded.set(SlotProp.Shadow, make(SlotProp.Shadow, packI16(encodeTone(values.shadowTone, true))))
  }
  if (!mono) {
    encoded.set(SlotProp.Color, make(SlotProp.Color, packI16(Math.round(clamp(values.color, -4, 4) * 10))))
  }
  encoded.set(SlotProp.Sharpness, make(SlotProp.Sharpness, packI16(Math.round(clamp(values.sharpness, -4, 4) * 10))))
  const nrCode = NR_ENCODE[values.noiseReduction]
  encoded.set(SlotProp.HighISONR, nrCode !== undefined ? make(SlotProp.HighISONR, packU16(nrCode)) : make(SlotProp.HighISONR))
  encoded.set(SlotProp.Clarity, make(SlotProp.Clarity, packI16(Math.round(clamp(values.clarity, -5, 5) * 10))))

  const out: PropWrite[] = []
  for (const id of WRITE_ORDER) {
    if (mono && COLOR_ONLY_PROPS.has(id)) continue
    const bytes = encoded.get(id)
    if (!bytes) continue
    out.push({ propID: id, bytes })
  }
  return out
}

export function equivalentReadBack(propId: number, written: Uint8Array, read: Uint8Array): boolean {
  if (propId !== SlotProp.Grain) return false
  if (written.length !== 2 || read.length !== 2) return false
  const wVal = new DataView(written.buffer, written.byteOffset, 2).getUint16(0, true)
  const rVal = new DataView(read.buffer, read.byteOffset, 2).getUint16(0, true)
  return isSlotGrainOff(wVal) && isSlotGrainOff(rVal)
}

/** Port of `USBQualification.differences(_:_:)`. */
export function differences(a: SlotSnapshot[], b: SlotSnapshot[]): string[] {
  if (a.length !== b.length || a.some((s, i) => s.slot !== b[i].slot)) {
    return ['the slot lists differ']
  }
  const out: string[] = []
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.name !== y.name) out.push(`C${x.slot} name`)
    const px = new Map<number, string>()
    for (const p of x.props) {
      if (!px.has(p.id)) px.set(p.id, p.hex)
    }
    const py = new Map<number, string>()
    for (const p of y.props) {
      if (!py.has(p.id)) py.set(p.id, p.hex)
    }
    const ids = Array.from(new Set([...px.keys(), ...py.keys()])).sort((m, n) => m - n)
    for (const id of ids) {
      const hx = px.get(id)
      const hy = py.get(id)
      if (hx === hy) continue
      if (id === SlotProp.Grain && hx && hy) {
        const bx = hexToBytes(hx)
        const by = hexToBytes(hy)
        if (bx && by && equivalentReadBack(id, bx, by)) continue
      }
      out.push(`C${x.slot} ${hex16(id)}`)
    }
  }
  return out
}

// ==========================================================================
// Low-level PTP Slot Primitives (FujiCamera.swift parity)
// ==========================================================================

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve()
}

function propLabel(id: number): string {
  return PROP_LABELS[id] ?? hex16(id)
}

function refusalHint(id: number): string {
  return REJECT_HINT[id] ?? `${propLabel(id)} refused by the camera`
}

async function selectSlot(io: QualifyCameraIO, slot: number, timing: QualifyTiming): Promise<void> {
  if (slot < 1 || slot > 7) throw new Error(`Slot must be 1–7, got ${slot}`)
  if (!await io.writeProp(SlotProp.Slot, packU16(slot))) {
    throw new Error(`Camera refused to select C${slot}`)
  }
  await sleep(timing.slotSettleMs)
}

async function readSlot(io: QualifyCameraIO, slot: number, timing: QualifyTiming): Promise<SlotSnapshot> {
  await selectSlot(io, slot, timing)
  const nameBytes = await io.readProp(SlotProp.Name)
  if (!nameBytes) {
    throw new Error(`Could not read C${slot}'s name. Nothing was written.`)
  }
  const name = parsePTPStringRaw(nameBytes)
  const props: SlotSnapshotProp[] = []
  for (let id = SLOT_BLOCK_START; id <= SLOT_BLOCK_END; id++) {
    const bytes = await io.readProp(id)
    if (bytes) props.push({ id, hex: bytesToHex(bytes) })
  }
  return { slot, name, props }
}

async function readSlotIfPresent(
  io: QualifyCameraIO,
  slot: number,
  timing: QualifyTiming,
): Promise<SlotSnapshot | null> {
  if (!await io.writeProp(SlotProp.Slot, packU16(slot))) return null
  await sleep(timing.slotSettleMs)
  const nameBytes = await io.readProp(SlotProp.Name)
  if (!nameBytes) return null
  const name = parsePTPStringRaw(nameBytes)
  const props: SlotSnapshotProp[] = []
  for (let id = SLOT_BLOCK_START; id <= SLOT_BLOCK_END; id++) {
    const bytes = await io.readProp(id)
    if (bytes) props.push({ id, hex: bytesToHex(bytes) })
  }
  return { slot, name, props }
}

/**
 * Port of `FujiCamera.readExistingSlots()`.
 * Probes C1–C7 in order, retrying once on refusal before treating a slot as missing,
 * rejects gaps, and enforces `KNOWN_SLOT_COUNTS` for bodies with hardware-known slot counts.
 */
export async function readExistingSlots(
  io: QualifyCameraIO,
  model: string,
  timing: QualifyTiming,
): Promise<SlotSnapshot[]> {
  const out: SlotSnapshot[] = []
  const missing: number[] = []
  for (let s = 1; s <= 7; s++) {
    let snap = await readSlotIfPresent(io, s, timing)
    if (!snap) snap = await readSlotIfPresent(io, s, timing)
    if (snap) {
      if (missing.length > 0) {
        throw new Error(`C${s} answered but C${missing[0]} did not, so the camera's slots could not be read reliably. Nothing was written.`)
      }
      out.push(snap)
    } else {
      missing.push(s)
    }
  }
  if (out.length === 0) {
    throw new Error("Could not read C1's name. Nothing was written.")
  }
  const known = knownSlotCount(model)
  if (known !== null && out.length !== known) {
    throw new Error(`Could not read C${out.length + 1}'s name (${model} has ${known} custom slots). Nothing was written.`)
  }
  return out
}

async function writeSlot(
  io: QualifyCameraIO,
  slot: number,
  name: string,
  values: PresetUIValues,
  base: RawSlotProp[],
  keepDrPriority: boolean,
  timing: QualifyTiming,
  log: (msg: string) => void,
): Promise<SlotWriteReport> {
  const props = encodeSlotWrites(values, base, { unlockDrpForRestore: keepDrPriority })
  await selectSlot(io, slot, timing)

  if (!await io.writeProp(SlotProp.Name, packPTPString(name))) {
    throw new Error(`Camera refused the name for C${slot}`)
  }

  const rejected: string[] = []
  const hints: string[] = []
  const written: PropWrite[] = []

  for (const p of props) {
    await sleep(timing.writeGapMs)
    if (await io.writeProp(p.propID, p.bytes)) {
      written.push(p)
      continue
    }

    // DR400/DR200 are refused when the camera's current ISO is below their minimum: step down.
    if (p.propID === SlotProp.DynamicRange) {
      const want = p.bytes.length >= 2
        ? new DataView(p.bytes.buffer, p.bytes.byteOffset, p.bytes.byteLength).getUint16(0, true)
        : 0
      let ok = 0
      if (want === 400 || want === 200) {
        for (const v of [200, 100]) {
          if (v < want && await io.writeProp(SlotProp.DynamicRange, packU16(v))) {
            ok = v
            break
          }
        }
      }
      if (ok !== 0) {
        written.push({ propID: SlotProp.DynamicRange, bytes: packU16(ok) })
        const msg = `DR stepped down to DR${ok} (camera ISO too low for more)`
        rejected.push(msg)
        hints.push(msg)
        continue
      }
    }

    rejected.push(REJECT_HINT[p.propID] ?? `${hex16(p.propID)}=${bytesToHex(p.bytes)}`)
    hints.push(refusalHint(p.propID))
  }

  if (keepDrPriority) {
    const drp = base.find(p => p.id === SlotProp.DRangePriority)
    if (drp && bytesToHex(drp.bytes) !== '0000') {
      if (await io.writeProp(SlotProp.DRangePriority, drp.bytes)) {
        const idx = written.findIndex(w => w.propID === SlotProp.DRangePriority)
        if (idx >= 0) {
          written[idx] = { propID: SlotProp.DRangePriority, bytes: drp.bytes }
        } else {
          written.push({ propID: SlotProp.DRangePriority, bytes: drp.bytes })
        }
      } else {
        rejected.push(`${hex16(SlotProp.DRangePriority)}=${bytesToHex(drp.bytes)} (the slot's own D-Range Priority)`)
        hints.push('D-Range Priority could not be put back')
      }
    }
  }

  const mismatched: string[] = []
  for (const p of written) {
    const rb = await io.readProp(p.propID)
    if (!rb) {
      mismatched.push(`${hex16(p.propID)} could not be read back`)
      hints.push(`${propLabel(p.propID)} could not be verified`)
      continue
    }
    if (!bytesEqual(rb, p.bytes) && !equivalentReadBack(p.propID, p.bytes, rb)) {
      mismatched.push(`${hex16(p.propID)} wrote ${bytesToHex(p.bytes)} read ${bytesToHex(rb)}`)
      hints.push(`${propLabel(p.propID)} didn't stick (camera kept a different value)`)
    }
  }

  const rbName = await io.readProp(SlotProp.Name)
  if (rbName) {
    const shown = parsePTPStringRaw(rbName)
    if (shown !== name) {
      mismatched.push(`name wrote "${name}" read "${shown}"`)
      hints.push(`name didn't stick (camera shows "${shown}")`)
    }
  } else {
    mismatched.push('name could not be read back')
    hints.push('name could not be verified')
  }

  const report: SlotWriteReport = {
    slot,
    name,
    written,
    attempted: props.length,
    rejected,
    mismatched,
    hints,
  }
  log(formatReportLine(report))
  return report
}

function formatReportLine(r: SlotWriteReport): string {
  let line = `C${r.slot} "${r.name}": ${r.written.length}/${r.attempted} written`
  if (r.rejected.length > 0) line += ` · ${r.rejected.join(' · ')}`
  if (r.mismatched.length > 0) line += ` · DIDN'T STICK: ${r.mismatched.join(', ')}`
  return line
}

async function restoreRawProp(
  io: QualifyCameraIO,
  p: PropWrite,
  report: SlotWriteReport,
  timing: QualifyTiming,
): Promise<boolean> {
  report.attempted += 1
  await sleep(timing.writeGapMs)
  if (!await io.writeProp(p.propID, p.bytes)) {
    report.rejected.push(`${hex16(p.propID)} recovery refused`)
    report.hints.push(`${propLabel(p.propID)} could not be restored`)
    return false
  }
  report.written.push(p)
  const rb = await io.readProp(p.propID)
  if (!rb || !bytesEqual(rb, p.bytes)) {
    report.mismatched.push(`${hex16(p.propID)} recovery could not be verified`)
    report.hints.push(`${propLabel(p.propID)} could not be verified after recovery`)
    return false
  }
  return true
}

async function restoreHiddenColor(
  io: QualifyCameraIO,
  props: RawSlotProp[],
  report: SlotWriteReport,
  timing: QualifyTiming,
): Promise<void> {
  const saved = new Map<number, Uint8Array>()
  for (const p of props) saved.set(p.id, p.bytes)

  const hiddenIds = [
    SlotProp.ColorChrome,
    SlotProp.ColorChromeFxBlue,
    SlotProp.WBShiftR,
    SlotProp.WBShiftB,
    SlotProp.Color,
  ]

  for (const id of hiddenIds) {
    const bytes = saved.get(id)
    if (!bytes) continue
    const cur = await io.readProp(id)
    if (cur && bytesEqual(cur, bytes)) continue

    if (id === SlotProp.Color) {
      const originalSim = saved.get(SlotProp.FilmSimulation)
      if (!originalSim) {
        report.mismatched.push('saved film simulation missing; hidden color was not restored')
        report.hints.push('The saved film simulation is missing, so color could not be restored')
        continue
      }
      try {
        const enabled = await restoreRawProp(
          io,
          { propID: SlotProp.FilmSimulation, bytes: packU16(FilmSim.Provia) },
          report,
          timing,
        )
        if (enabled) {
          await restoreRawProp(io, { propID: id, bytes }, report, timing)
        }
      } catch (err) {
        try { await io.writeProp(SlotProp.FilmSimulation, originalSim) } catch { /* best-effort */ }
        throw err
      }
      await restoreRawProp(io, { propID: SlotProp.FilmSimulation, bytes: originalSim }, report, timing)
    } else {
      await restoreRawProp(io, { propID: id, bytes }, report, timing)
    }
  }
}

async function restoreSlots(
  io: QualifyCameraIO,
  slots: SlotSnapshot[],
  timing: QualifyTiming,
  log: (msg: string) => void,
): Promise<SlotWriteReport[]> {
  const reports: SlotWriteReport[] = []
  for (const s of slots) {
    const props = snapshotToRawProps(s)
    const values = decodeSlotValues(props)
    const report = await writeSlot(io, s.slot, s.name, values, props, true, timing, log)
    if (MONOCHROME_SIM_CODES.has(values.filmSimulation)) {
      await restoreHiddenColor(io, props, report, timing)
    }
    for (const p of props) {
      const got = await io.readProp(p.id)
      if (!got) {
        report.mismatched.push(`${hex16(p.id)} could not be read back after recovery`)
        report.hints.push(`${propLabel(p.id)} could not be verified after recovery`)
        continue
      }
      if (!bytesEqual(got, p.bytes) && !equivalentReadBack(p.id, p.bytes, got)) {
        report.mismatched.push(`${hex16(p.id)} was not restored to its saved value`)
        report.hints.push(`${propLabel(p.id)} was not fully restored`)
      }
    }
    log(`recovery: ${formatReportLine(report)}`)
    reports.push(report)
  }
  return reports
}

// ==========================================================================
// Qualification Bar Steps
// ==========================================================================

interface Identity {
  model: string
  firmware: string
  info: DeviceInfo
  verified: boolean
}

async function admit(io: QualifyCameraIO, qualifyUnverifiedFirmware: boolean): Promise<Identity> {
  const info = await io.getDeviceInfo()
  const model = info.model.trim()
  const firmware = normalizeFirmware(info.deviceVersion)
  if (!firmware) {
    throw new Error(`The camera reports firmware "${info.deviceVersion}", not an exact version such as 1.31. Nothing was written.`)
  }
  const verified = USB_VERIFIED_FIRMWARE[modelKey(model)]?.has(firmware) ?? false
  if (!verified && !qualifyUnverifiedFirmware) {
    const verifiedList = Array.from(USB_VERIFIED_FIRMWARE[modelKey(model)] ?? []).sort().join(', ') || 'none'
    throw new Error(
      `${model} ${readOnlyNotice(info.deviceVersion)} (writes verified on ${verifiedList}). `
      + `Nothing was written. To qualify this firmware: fuji qualify-usb ${QUALIFY_FLAG} (docs/COMPATIBILITY.md).`,
    )
  }
  if (!info.serialNumber.trim() || !info.properties.includes(SlotProp.Slot)) {
    throw new Error("The camera's serial number or custom-slot editing could not be established. Nothing was written.")
  }
  return { model, firmware, info, verified }
}

function restartNotRun(slot: number): string {
  return `Not run yet: switch nothing; run fuji qualify-usb --restart-check (it leaves the test look in C${slot} for one power cycle, then puts C${slot} back).`
}

function allSlotsLabel(count: number): string {
  return count === 7 ? 'all seven slots' : `all ${count} slots`
}

function nextGuidance(result: USBQualifyResult, slot: number): string {
  switch (result) {
    case 'passed_current_session':
      return `For the restart check run fuji qualify-usb --restart-check --record <this record> --backup <backup file>; it leaves the test look in C${slot}, you switch the camera off and on, and you run the same command with the record it writes.`
    case 'restart_pending':
      return `Switch the camera off and on now (C${slot} holds the test look), set USB RAW CONV./BACKUP RESTORE again, then run fuji qualify-usb --restart-check --record <this record> --backup <backup file>.`
    case 'qualified':
      return 'Check that it holds nothing private, then post it in an Add Camera issue at https://github.com/maam00/fujikit/issues/new?template=add_camera.yml (docs/COMPATIBILITY.md). This record authorizes nothing by itself.'
    case 'not_qualified':
      return `Not qualified. Keep the backup. If C${slot} or any slot differs from it, put it back with fuji restore <backup file> --slot ${slot} ${QUALIFY_FLAG} (omit --slot for every slot).`
  }
}

const KELVIN_SKIPPED =
  "white balances: Kelvin (a slot's Kelvin number can't be read while it uses another white balance, so it couldn't be put back exactly; run --full with the last slot set to a Kelvin white balance to cover it)"

type CoverageGroupKey =
  | 'film_simulations'
  | 'white_balances'
  | 'grain'
  | 'color_chrome'
  | 'color_chrome_fx_blue'

const COVERAGE_FILM_SIMS: ReadonlyArray<{ label: string; code: number }> = [
  { label: 'Provia', code: FilmSim.Provia },
  { label: 'Velvia', code: FilmSim.Velvia },
  { label: 'Astia', code: FilmSim.Astia },
  { label: 'Classic Chrome', code: FilmSim.ClassicChrome },
  { label: 'Reala Ace', code: FilmSim.RealaAce },
  { label: 'Pro Neg Hi', code: FilmSim.ProNegHi },
  { label: 'Pro Neg Std', code: FilmSim.ProNegStd },
  { label: 'Classic Neg', code: FilmSim.ClassicNeg },
  { label: 'Nostalgic Neg', code: FilmSim.NostalgicNeg },
  { label: 'Eterna', code: FilmSim.Eterna },
  { label: 'Eterna Bleach Bypass', code: FilmSim.EternaBleach },
  { label: 'Acros', code: FilmSim.Acros },
  { label: 'Acros+Ye', code: FilmSim.AcrosYe },
  { label: 'Acros+R', code: FilmSim.AcrosR },
  { label: 'Acros+G', code: FilmSim.AcrosG },
  { label: 'Monochrome', code: FilmSim.Monochrome },
  { label: 'Monochrome+Ye', code: FilmSim.MonochromeYe },
  { label: 'Monochrome+R', code: FilmSim.MonochromeR },
  { label: 'Monochrome+G', code: FilmSim.MonochromeG },
  { label: 'Sepia', code: FilmSim.Sepia },
]

const COVERAGE_WHITE_BALANCES: ReadonlyArray<{ label: string; code: number; isKelvin?: boolean }> = [
  { label: 'Auto', code: WBMode.Auto },
  { label: 'Auto Ambience', code: WBMode.AmbiencePriority },
  { label: 'Daylight', code: WBMode.Daylight },
  { label: 'Shade', code: WBMode.Shade },
  { label: 'Fluorescent 1', code: WBMode.Fluorescent1 },
  { label: 'Fluorescent 2', code: WBMode.Fluorescent2 },
  { label: 'Fluorescent 3', code: WBMode.Fluorescent3 },
  { label: 'Incandescent', code: WBMode.Incandescent },
  { label: 'Kelvin 5600', code: WBMode.ColorTemp, isKelvin: true },
]

const COVERAGE_GRAIN: ReadonlyArray<{ label: string; effect: number }> = [
  { label: 'Off', effect: GrainEffect.Off },
  { label: 'Weak Small', effect: GrainEffect.WeakSmall },
  { label: 'Strong Small', effect: GrainEffect.StrongSmall },
  { label: 'Weak Large', effect: GrainEffect.WeakLarge },
  { label: 'Strong Large', effect: GrainEffect.StrongLarge },
]

const COVERAGE_EFFECTS: ReadonlyArray<{ label: string; level: number }> = [
  { label: 'Off', level: 0 },
  { label: 'Weak', level: 1 },
  { label: 'Strong', level: 2 },
]

function coverageLooks(
  base: QualifyLook,
  kelvin: boolean,
): Array<{ group: CoverageGroupKey; label: string; look: QualifyLook }> {
  const out: Array<{ group: CoverageGroupKey; label: string; look: QualifyLook }> = []
  for (const sim of COVERAGE_FILM_SIMS) {
    out.push({
      group: 'film_simulations',
      label: sim.label,
      look: { name: base.name, values: { ...base.values, filmSimulation: sim.code } },
    })
  }
  for (const wb of COVERAGE_WHITE_BALANCES) {
    if (wb.isKelvin && !kelvin) continue
    out.push({
      group: 'white_balances',
      label: wb.label,
      look: {
        name: base.name,
        values: { ...base.values, whiteBalance: wb.code, wbColorTemp: wb.isKelvin ? 5600 : 0 },
      },
    })
  }
  for (const grain of COVERAGE_GRAIN) {
    out.push({
      group: 'grain',
      label: grain.label,
      look: { name: base.name, values: { ...base.values, grainEffect: grain.effect } },
    })
  }
  for (const level of COVERAGE_EFFECTS) {
    out.push({
      group: 'color_chrome',
      label: level.label,
      look: { name: base.name, values: { ...base.values, colorChrome: level.level } },
    })
  }
  for (const level of COVERAGE_EFFECTS) {
    out.push({
      group: 'color_chrome_fx_blue',
      label: level.label,
      look: { name: base.name, values: { ...base.values, colorChromeFxBlue: level.level } },
    })
  }
  return out
}

async function cover(
  io: QualifyCameraIO,
  look: QualifyLook,
  start: SlotSnapshot,
  slot: number,
  kelvin: boolean,
  timing: QualifyTiming,
  log: (msg: string) => void,
): Promise<USBQualifyCoverage> {
  const coverage: USBQualifyCoverage = {
    result: 'passed',
    film_simulations: { passed: [], failed: [] },
    white_balances: { passed: [], failed: [] },
    grain: { passed: [], failed: [] },
    color_chrome: { passed: [], failed: [] },
    color_chrome_fx_blue: { passed: [], failed: [] },
    skipped: [],
  }
  if (!kelvin) coverage.skipped.push(KELVIN_SKIPPED)

  let current = start
  for (const item of coverageLooks(look, kelvin)) {
    const r = await writeAndReadBack(io, item.look, current, slot, timing, () => {})
    current = r.snapshot
    if (r.write.result === 'passed' && r.readback.result === 'passed') {
      coverage[item.group].passed.push(item.label)
    } else {
      const why = r.write.result !== 'passed' ? r.write.detail : r.readback.detail
      coverage[item.group].failed.push(`${item.label}: ${why}`)
      coverage.result = 'failed'
    }
  }

  const groups = [
    coverage.film_simulations,
    coverage.white_balances,
    coverage.grain,
    coverage.color_chrome,
    coverage.color_chrome_fx_blue,
  ]
  const passedCount = groups.reduce((acc, g) => acc + g.passed.length, 0)
  const failedCount = groups.reduce((acc, g) => acc + g.failed.length, 0)
  log(`coverage: ${passedCount} value(s) written and read back` + (failedCount === 0 ? '' : `; not accepted: ${failedCount}`))
  return coverage
}

function stopped(record: USBQualifyRecord, err: unknown): void {
  const reason = err instanceof Error ? err.message : String(err)
  const why = `Stopped after writing may have begun (${reason}); camera state is not verified.`
  if (record.checks.write.result === 'not_run') record.checks.write = { result: 'failed', detail: why }
  if (record.checks.readback.result === 'not_run') record.checks.readback = { result: 'failed', detail: why }
  if (record.checks.exact_restore.result !== 'passed') record.checks.exact_restore = { result: 'failed', detail: why }
  if (record.checks.restart_persistence.result !== 'passed') record.checks.restart_persistence = { result: 'not_run', detail: why }
}

async function writeAndReadBack(
  io: QualifyCameraIO,
  look: QualifyLook,
  base: SlotSnapshot,
  slot: number,
  timing: QualifyTiming,
  log: (msg: string) => void,
): Promise<{ write: USBQualifyCheck; readback: USBQualifyCheck; snapshot: SlotSnapshot }> {
  const safeName = slotNameSafe(look.name)
  const baseProps = snapshotToRawProps(base)
  const expected = encodeSlotWrites(look.values, baseProps)
  const report = await writeSlot(io, slot, safeName, look.values, baseProps, false, timing, log)

  const write: USBQualifyCheck = report.rejected.length === 0 && report.written.length === report.attempted
    ? {
        result: 'passed',
        detail: `The test look "${safeName}" went into C${slot} over USB: the name and all ${report.attempted} properties were acknowledged, none refused or stepped down.`,
      }
    : {
        result: 'failed',
        detail: `The camera refused part of the test look in C${slot}: ${report.rejected.join('; ')}.`,
      }

  const now = await readSlot(io, slot, timing)
  const problems = [...report.mismatched]
  if (now.name !== safeName) problems.push('the name reads back differently')

  const got = new Map<number, Uint8Array>()
  for (const p of now.props) {
    if (!got.has(p.id)) {
      const b = hexToBytes(p.hex)
      if (b) got.set(p.id, b)
    }
  }

  for (const w of expected) {
    const bytes = got.get(w.propID)
    if (!bytes) {
      problems.push(`${hex16(w.propID)} is missing`)
      continue
    }
    if (!bytesEqual(bytes, w.bytes) && !equivalentReadBack(w.propID, w.bytes, bytes)) {
      problems.push(`${hex16(w.propID)} differs`)
    }
  }

  const writtenIds = new Set(expected.map(w => w.propID))
  const old = new Map<number, Uint8Array>()
  for (const p of base.props) {
    if (!old.has(p.id)) {
      const b = hexToBytes(p.hex)
      if (b) old.set(p.id, b)
    }
  }
  const allIds = Array.from(new Set([...old.keys(), ...got.keys()])).sort((a, b) => a - b)
  for (const id of allIds) {
    if (!writtenIds.has(id) && !bytesEqual(old.get(id), got.get(id))) {
      problems.push(`${hex16(id)} changed although the look doesn't write it`)
    }
  }

  const readback: USBQualifyCheck = problems.length === 0
    ? {
        result: 'passed',
        detail: `Every written property and the name read back from a fresh C${slot} snapshot; only Grain Off may read 6 or 7 for a written 1. C${slot}'s other properties did not move.`,
      }
    : {
        result: 'failed',
        detail: `C${slot} read back differently: ${problems.slice(0, 10).join('; ')}.`,
      }

  log(`C${slot} readback: ${readback.result}`)
  return { write, readback, snapshot: now }
}

async function restoreAndCompare(
  io: QualifyCameraIO,
  backup: SlotBackup,
  model: string,
  timing: QualifyTiming,
  log: (msg: string) => void,
): Promise<USBQualifyCheck> {
  const slot = backup.slots.length
  const reports = await restoreSlots(io, [backup.slots[slot - 1]], timing, log)
  const after = await readExistingSlots(io, model, timing)
  const diffs = differences(backup.slots, after)
  const notes = reports.flatMap(r => [...r.rejected, ...r.mismatched])
  log(`C${slot} restore: ${notes.length === 0 ? 'clean' : notes.join('; ')} · final comparison: ${diffs.length === 0 ? 'identical' : diffs.join(', ')}`)

  if (notes.length === 0 && diffs.length === 0) {
    return {
      result: 'passed',
      detail: `C${slot} was put back from the session's backup; a final read of ${allSlotsLabel(slot)} matched that backup byte for byte (names and every property).`,
    }
  }

  return {
    result: 'failed',
    detail: `C${slot} was not put back exactly: `
      + (notes.length === 0 ? '' : `restore notes ${notes.slice(0, 6).join('; ')}; `)
      + (diffs.length === 0 ? 'the final comparison matched.' : `the final comparison differs at ${diffs.slice(0, 10).join(', ')}.`)
      + ' Keep the backup.',
  }
}

/**
 * Run the full USB qualification bar (`fuji qualify-usb`).
 *
 * Throws only before any write begins (admit check, incomplete backup, or `keepBackup` failure).
 * Once writing begins, any failure is captured in the returned `record`.
 */
export async function runUSBQualification(
  io: QualifyCameraIO,
  opts: USBQualifyOptions,
): Promise<USBQualifyOutcome> {
  const look = opts.look ?? QUALIFY_TEST_LOOK
  const full = opts.full ?? false
  const timing = opts.timing ?? CAMERA_QUALIFY_TIMING
  const log = opts.log ?? (() => {})
  const date = opts.date ?? new Date().toISOString().slice(0, 10)

  const id = await admit(io, opts.qualifyUnverifiedFirmware)
  log(
    `${id.model} `
    + (id.verified
      ? `firmware ${id.firmware} has verified writes; running the bar as a re-check`
      : `${readOnlyNotice(id.firmware)}: qualifying it on its last custom slot only`),
  )

  const before = await readExistingSlots(io, id.model, timing)
  const slot = before.length

  for (const s of before) {
    const rawProps = snapshotToRawProps(s)
    const values = decodeSlotValues(rawProps)
    const needed = new Set(encodeSlotWrites(values).map(w => w.propID))
    const have = new Set(rawProps.map(p => p.id))
    for (const propID of needed) {
      if (!have.has(propID)) {
        throw new Error(`C${s.slot} could not be fully backed up on this firmware. Nothing was written.`)
      }
    }
  }

  const backup: SlotBackup = {
    model: id.info.model,
    at: new Date().toISOString(),
    serial: id.info.serialNumber,
    firmware: id.info.deviceVersion,
    slots: before,
  }
  const backupJson = JSON.stringify(backup, null, 2)
  const backupSHA256 = await sha256Hex(backupJson)

  // Durable barrier: nothing is written before `keepBackup` resolves.
  await opts.keepBackup(backup, backupJson)
  log(`backed up C1–C${slot} (private file, sha256 ${backupSHA256.slice(0, 12)}…); the test uses C${slot}`)

  const safeName = slotNameSafe(look.name)
  const record: USBQualifyRecord = {
    schema_version: EVIDENCE_SCHEMA,
    profile: `${id.model.replace(/\s+/g, '')}-${id.firmware}`,
    model: id.model,
    firmware: id.firmware,
    transport: 'usb',
    tool: 'FilmKit Studio (WebUSB port of fuji qualify-usb)',
    host: opts.host,
    date,
    supervised: true,
    operator: "the camera's owner, running FilmKit Studio USB qualification with the camera attached",
    backup_before_write: true,
    backup_sha256: backupSHA256,
    target: `C${slot}`,
    test_look: safeName,
    verified_before_run: id.verified,
    result: 'not_qualified',
    checks: {
      write: { result: 'not_run', detail: 'not reached' },
      readback: { result: 'not_run', detail: 'not reached' },
      exact_restore: { result: 'not_run', detail: 'not reached' },
      restart_persistence: { result: 'not_run', detail: restartNotRun(slot) },
    },
    not_covered: ['other bodies', 'values other than the test look', 'photographs', 'Bluetooth writes', 'other host OSes and native ImageCaptureCore'],
    private_material: "The raw backup holds the camera's serial and slot bytes; it stays with the owner and is not part of this record.",
    next: '',
  }

  try {
    const written = await writeAndReadBack(io, look, before[slot - 1], slot, timing, log)
    record.checks.write = written.write
    record.checks.readback = written.readback
    if (full && written.write.result === 'passed' && written.readback.result === 'passed') {
      const targetWB = decodeSlotValues(snapshotToRawProps(before[slot - 1])).whiteBalance
      record.coverage = await cover(
        io,
        look,
        written.snapshot,
        slot,
        targetWB === WBMode.ColorTemp,
        timing,
        log,
      )
      record.not_covered = record.not_covered.map(entry =>
        entry === 'values other than the test look'
          ? 'values other than the test look and those under coverage'
          : entry,
      )
    }
    record.checks.exact_restore = await restoreAndCompare(io, backup, id.model, timing, log)
  } catch (err) {
    stopped(record, err)
  }

  const currentSessionPassed =
    record.checks.write.result === 'passed' &&
    record.checks.readback.result === 'passed' &&
    record.checks.exact_restore.result === 'passed'

  record.result = currentSessionPassed ? 'passed_current_session' : 'not_qualified'
  record.next = nextGuidance(record.result, slot)

  return {
    record,
    backup,
    backupJson,
    ok: record.result !== 'not_qualified',
  }
}

/**
 * SHA-256 over a slot's name and properties sorted by code (`USBQualification.snapshotHash`).
 */
export async function snapshotHash(s: SlotSnapshot): Promise<string> {
  const sortedProps = [...s.props].sort((a, b) => a.id - b.id)
  const text = [s.name, ...sortedProps.map(p => `${p.id}:${p.hex}`)].join('\n')
  return sha256Hex(text)
}

function requireSameCamera(
  backup: SlotBackup,
  fresh: { model: string; serial: string; firmware: string },
): void {
  if (
    !backup.serial ||
    !backup.firmware ||
    backup.serial !== fresh.serial ||
    backup.model !== fresh.model ||
    backup.firmware !== fresh.firmware
  ) {
    throw new Error('This backup needs the same camera and firmware, with a verified serial number. Nothing was written.')
  }
}

export function targetSlotFromRecord(record: Pick<USBQualifyRecord, 'target'>): number {
  const parsed = Number.parseInt((record.target ?? '').slice(1), 10)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 7 ? parsed : QUALIFY_SLOT
}

function cloneCoverageGroup(g: USBQualifyCoverageGroup): USBQualifyCoverageGroup {
  return { passed: [...g.passed], failed: [...g.failed] }
}

function cloneRecord(input: USBQualifyRecord): USBQualifyRecord {
  const out: USBQualifyRecord = {
    ...input,
    checks: {
      write: { ...input.checks.write },
      readback: { ...input.checks.readback },
      exact_restore: { ...input.checks.exact_restore },
      restart_persistence: { ...input.checks.restart_persistence },
    },
    not_covered: [...input.not_covered],
  }
  if (input.coverage) {
    out.coverage = {
      result: input.coverage.result,
      film_simulations: cloneCoverageGroup(input.coverage.film_simulations),
      white_balances: cloneCoverageGroup(input.coverage.white_balances),
      grain: cloneCoverageGroup(input.coverage.grain),
      color_chrome: cloneCoverageGroup(input.coverage.color_chrome),
      color_chrome_fx_blue: cloneCoverageGroup(input.coverage.color_chrome_fx_blue),
      skipped: [...input.coverage.skipped],
    }
  }
  return out
}

function isCoverageGroup(val: unknown): val is USBQualifyCoverageGroup {
  if (!val || typeof val !== 'object') return false
  const g = val as Record<string, unknown>
  return (
    Array.isArray(g.passed) &&
    g.passed.every(x => typeof x === 'string') &&
    Array.isArray(g.failed) &&
    g.failed.every(x => typeof x === 'string')
  )
}

function isCoverage(val: unknown): val is USBQualifyCoverage {
  if (!val || typeof val !== 'object') return false
  const c = val as Record<string, unknown>
  if (c.result !== 'passed' && c.result !== 'failed' && c.result !== 'not_run') return false
  if (
    !isCoverageGroup(c.film_simulations) ||
    !isCoverageGroup(c.white_balances) ||
    !isCoverageGroup(c.grain) ||
    !isCoverageGroup(c.color_chrome) ||
    !isCoverageGroup(c.color_chrome_fx_blue)
  ) {
    return false
  }
  return Array.isArray(c.skipped) && c.skipped.every(x => typeof x === 'string')
}

export function parseQualifyRecord(raw: unknown): USBQualifyRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.schema_version !== EVIDENCE_SCHEMA) return null
  if (typeof r.model !== 'string' || typeof r.firmware !== 'string' || typeof r.backup_sha256 !== 'string') return null
  if (
    r.result !== 'passed_current_session' &&
    r.result !== 'restart_pending' &&
    r.result !== 'qualified' &&
    r.result !== 'not_qualified'
  ) {
    return null
  }
  if (!r.checks || typeof r.checks !== 'object') return null
  const checks = r.checks as Record<string, unknown>
  for (const key of ['write', 'readback', 'exact_restore', 'restart_persistence']) {
    const c = checks[key]
    if (!c || typeof c !== 'object') return null
    const cr = (c as Record<string, unknown>).result
    if (cr !== 'passed' && cr !== 'failed' && cr !== 'not_run') return null
    if (typeof (c as Record<string, unknown>).detail !== 'string') return null
  }
  if (r.coverage !== undefined && !isCoverage(r.coverage)) return null
  return r as unknown as USBQualifyRecord
}

export function parseSlotBackup(raw: unknown): SlotBackup | null {
  if (!raw || typeof raw !== 'object') return null
  const b = raw as Record<string, unknown>
  if (typeof b.model !== 'string' || typeof b.at !== 'string' || !Array.isArray(b.slots)) return null
  for (const s of b.slots) {
    if (!s || typeof s !== 'object') return null
    const slotObj = s as Record<string, unknown>
    if (typeof slotObj.slot !== 'number' || typeof slotObj.name !== 'string' || !Array.isArray(slotObj.props)) {
      return null
    }
  }
  return b as unknown as SlotBackup
}

/**
 * Restart persistence check (`fuji qualify-usb --restart-check`), run twice around a power cycle:
 * - First run (`passed_current_session` → `restart_pending`): verifies camera still equals backup,
 *   writes the test look into the target slot and leaves it there, storing `restart_probe_sha256`.
 * - Second run (`restart_pending` → `qualified` / `not_qualified`): after power cycle, verifies
 *   target slot still matches `restart_probe_sha256` and earlier slots match backup, restores
 *   target slot, and re-verifies all slots.
 */
export async function runUSBRestartCheck(
  io: QualifyCameraIO,
  opts: USBRestartCheckOptions,
): Promise<USBQualifyOutcome> {
  const input = opts.record
  const backup = opts.backup
  const backupJson = opts.backupJson
  const look = opts.look ?? QUALIFY_TEST_LOOK
  const timing = opts.timing ?? CAMERA_QUALIFY_TIMING
  const log = opts.log ?? (() => {})

  if (
    input.schema_version !== EVIDENCE_SCHEMA ||
    (input.result !== 'passed_current_session' && input.result !== 'restart_pending')
  ) {
    throw new Error(`This record is ${input.result}; the restart check follows a passed qualification run. Nothing was written.`)
  }

  let parsedBackup: SlotBackup | null = null
  try {
    parsedBackup = parseSlotBackup(JSON.parse(backupJson))
  } catch {
    parsedBackup = null
  }
  if (
    (await sha256Hex(backupJson)) !== input.backup_sha256 ||
    !parsedBackup ||
    JSON.stringify(parsedBackup) !== JSON.stringify(backup)
  ) {
    throw new Error('This backup is not the one the record was made with. Nothing was written.')
  }

  const id = await admit(io, opts.qualifyUnverifiedFirmware)
  if (id.model !== input.model || id.firmware !== input.firmware) {
    throw new Error(`The record is for ${input.model} ${input.firmware}; this camera is ${id.model} ${id.firmware}. Nothing was written.`)
  }

  requireSameCamera(backup, {
    model: id.info.model,
    serial: id.info.serialNumber,
    firmware: id.info.deviceVersion,
  })

  const slot = targetSlotFromRecord(input)
  if (backup.slots.length === 0 || !backup.slots.every((s, idx) => s.slot === idx + 1) || slot !== backup.slots.length) {
    throw new Error(`The backup doesn't hold C1–C${slot}. Nothing was written.`)
  }

  const record = cloneRecord(input)
  const now = await readExistingSlots(io, id.model, timing)
  if (now.length !== backup.slots.length) {
    throw new Error(`The camera answers for ${now.length} custom slot(s); the backup holds ${backup.slots.length}. Nothing was written.`)
  }

  if (input.result === 'passed_current_session') {
    const drift = differences(backup.slots, now)
    if (drift.length > 0) {
      throw new Error(
        `The camera no longer matches the backup (${drift.slice(0, 6).join(', ')}). Nothing was written; run the whole qualification again.`,
      )
    }

    try {
      const written = await writeAndReadBack(io, look, backup.slots[slot - 1], slot, timing, log)
      if (written.write.result !== 'passed' || written.readback.result !== 'passed') {
        record.checks.write = written.write
        record.checks.readback = written.readback
        record.checks.exact_restore = await restoreAndCompare(io, backup, id.model, timing, log)
        record.checks.restart_persistence = {
          result: 'not_run',
          detail: 'Not started: the test look did not read back cleanly before the restart.',
        }
        record.result = 'not_qualified'
        record.next = nextGuidance('not_qualified', slot)
        return { record, backup, backupJson, ok: false }
      }

      record.restart_probe_sha256 = await snapshotHash(written.snapshot)
      record.checks.restart_persistence = {
        result: 'not_run',
        detail: `Pending: C${slot} holds the test look, read back cleanly; switch the camera off and on, then run the restart check again.`,
      }
      record.result = 'restart_pending'
    } catch (err) {
      stopped(record, err)
      record.result = 'not_qualified'
    }

    record.next = nextGuidance(record.result, slot)
    return { record, backup, backupJson, ok: record.result !== 'not_qualified' }
  }

  // Second run, after the power cycle.
  const probe = input.restart_probe_sha256
  if (!probe) {
    throw new Error('The pending record has no restart probe. Nothing was written.')
  }

  const kept = (await snapshotHash(now[slot - 1])) === probe
  const others = differences(backup.slots.slice(0, slot - 1), now.slice(0, slot - 1))
  if (kept && others.length === 0) {
    record.checks.restart_persistence = {
      result: 'passed',
      detail: `After the camera was switched off and on, C${slot} still held the test look exactly as written over USB (name and every property) and C1–C${slot - 1} still matched the backup.`,
    }
  } else {
    const parts: string[] = []
    if (!kept) parts.push(`C${slot} no longer held the test look as written`)
    if (others.length > 0) parts.push(`other slots differed from the backup (${others.slice(0, 6).join(', ')})`)
    record.checks.restart_persistence = {
      result: 'failed',
      detail: `After the camera was switched off and on, ${parts.join(' and ')}.`,
    }
  }
  delete record.restart_probe_sha256

  try {
    const restored = await restoreAndCompare(io, backup, id.model, timing, log)
    record.checks.exact_restore = restored.result === 'passed'
      ? {
          result: 'passed',
          detail: `${input.checks.exact_restore.detail} Re-confirmed after the restart check: C${slot} put back again and ${allSlotsLabel(slot)} matched the backup byte for byte.`,
        }
      : restored
  } catch (err) {
    stopped(record, err)
  }

  const allPassed =
    record.checks.write.result === 'passed' &&
    record.checks.readback.result === 'passed' &&
    record.checks.exact_restore.result === 'passed' &&
    record.checks.restart_persistence.result === 'passed'

  record.result = allPassed ? 'qualified' : 'not_qualified'
  record.next = nextGuidance(record.result, slot)

  return {
    record,
    backup,
    backupJson,
    ok: record.result !== 'not_qualified',
  }
}
