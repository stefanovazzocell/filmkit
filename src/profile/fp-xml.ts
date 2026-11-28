/**
 * Fujifilm X RAW Studio .FP1 / .FP2 / .FP3 XML import & export.
 *
 * Zero dependencies: uses browser DOMParser when available and a lightweight
 * pure-TS fallback in Node.js so unit tests can parse real .FP1/.FP2/.FP3 files.
 */

import {
  DRangePriority,
  FilmSim,
  GrainEffect,
  WBMode,
  nearestKelvinPreset,
} from './enums.ts'
import {
  PRESET_DEFAULTS,
  sanitizePresetName,
  sanitizePresetValues,
  type PresetUIValues,
} from './preset-translate.ts'

export interface FpXmlPreset {
  name: string
  device: string
  values: PresetUIValues
  /** Raw source filename if present in .FP2/.FP3 sidecars */
  sourceFileName?: string
}

// FilmSimulation XML token → FilmSim enum
const XML_TO_FILM_SIM: Record<string, number> = {
  Provia: FilmSim.Provia,
  Velvia: FilmSim.Velvia,
  Astia: FilmSim.Astia,
  Classic: FilmSim.ClassicChrome,
  ClassicNEGA: FilmSim.ClassicNeg,
  NEGAStd: FilmSim.ProNegStd,
  NEGAhi: FilmSim.ProNegHi,
  Acros: FilmSim.Acros,
  AcrosYe: FilmSim.AcrosYe,
  AcrosR: FilmSim.AcrosR,
  AcrosG: FilmSim.AcrosG,
  Eterna: FilmSim.Eterna,
  BleachBypass: FilmSim.EternaBleach,
  EternaBleachBypass: FilmSim.EternaBleach,
  NostalgicNEGA: FilmSim.NostalgicNeg,
  RealaACE: FilmSim.RealaAce,
  REALAACE: FilmSim.RealaAce,
  BW: FilmSim.Monochrome,
  BYe: FilmSim.MonochromeYe,
  BR: FilmSim.MonochromeR,
  BG: FilmSim.MonochromeG,
  Sepia: FilmSim.Sepia,
}

const FILM_SIM_TO_XML: Record<number, string> = {
  [FilmSim.Provia]: 'Provia',
  [FilmSim.Velvia]: 'Velvia',
  [FilmSim.Astia]: 'Astia',
  [FilmSim.ClassicChrome]: 'Classic',
  [FilmSim.ClassicNeg]: 'ClassicNEGA',
  [FilmSim.ProNegStd]: 'NEGAStd',
  [FilmSim.ProNegHi]: 'NEGAhi',
  [FilmSim.Acros]: 'Acros',
  [FilmSim.AcrosYe]: 'AcrosYe',
  [FilmSim.AcrosR]: 'AcrosR',
  [FilmSim.AcrosG]: 'AcrosG',
  [FilmSim.Eterna]: 'Eterna',
  [FilmSim.EternaBleach]: 'BleachBypass',
  [FilmSim.NostalgicNeg]: 'NostalgicNEGA',
  [FilmSim.RealaAce]: 'RealaACE',
  [FilmSim.Monochrome]: 'BW',
  [FilmSim.MonochromeYe]: 'BYe',
  [FilmSim.MonochromeR]: 'BR',
  [FilmSim.MonochromeG]: 'BG',
  [FilmSim.Sepia]: 'Sepia',
}

const XML_TO_WB: Record<string, number> = {
  AsShot: WBMode.AsShot,
  INVALID: WBMode.AsShot,
  Auto: WBMode.Auto,
  AutoWhitePriority: WBMode.AutoWhitePriority,
  WhitePriority: WBMode.AutoWhitePriority,
  AutoAmbiencePriority: WBMode.AmbiencePriority,
  AmbiencePriority: WBMode.AmbiencePriority,
  Daylight: WBMode.Daylight,
  Shade: WBMode.Shade,
  FLight1: WBMode.Fluorescent1,
  FLight2: WBMode.Fluorescent2,
  FLight3: WBMode.Fluorescent3,
  Incand: WBMode.Incandescent,
  Uwater: WBMode.Underwater,
  Temperature: WBMode.ColorTemp,
  Custom1: WBMode.Custom1,
  Custom2: WBMode.Custom2,
  Custom3: WBMode.Custom3,
}

const WB_TO_XML: Record<number, string> = {
  [WBMode.AsShot]: 'AsShot',
  [WBMode.Auto]: 'Auto',
  [WBMode.AutoWhitePriority]: 'AutoWhitePriority',
  [WBMode.AmbiencePriority]: 'AutoAmbiencePriority',
  [WBMode.Daylight]: 'Daylight',
  [WBMode.Shade]: 'Shade',
  [WBMode.Fluorescent1]: 'FLight1',
  [WBMode.Fluorescent2]: 'FLight2',
  [WBMode.Fluorescent3]: 'FLight3',
  [WBMode.Incandescent]: 'Incand',
  [WBMode.Underwater]: 'Uwater',
  [WBMode.ColorTemp]: 'Temperature',
  [WBMode.Custom1]: 'Custom1',
  [WBMode.Custom2]: 'Custom2',
  [WBMode.Custom3]: 'Custom3',
}

function parseEffectLevel(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const u = raw.trim().toUpperCase()
  if (u === 'OFF') return 0
  if (u === 'WEAK') return 1
  if (u === 'STRONG') return 2
  return undefined
}

function effectToXml(val: number): string {
  if (val === 1) return 'WEAK'
  if (val === 2) return 'STRONG'
  return 'OFF'
}

function parseExposureBias(raw: string | undefined): number {
  if (!raw) return 0
  const t = raw.trim()
  if (t === '0' || t === 'P0P00' || t === 'M0P00') return 0
  const m = t.match(/^([PM])(\d+)P(\d+)$/i)
  if (!m) {
    const n = parseFloat(t)
    return Number.isFinite(n) ? n : 0
  }
  const sign = m[1].toUpperCase() === 'M' ? -1 : 1
  const whole = parseInt(m[2], 10)
  const fracStr = m[3].padEnd(2, '0').slice(0, 2)
  const frac = parseInt(fracStr, 10) / 100
  // Snap to nearest 1/3 stop (0, 0.333, 0.667)
  const thirds = Math.round((whole + frac) * 3)
  return Math.round((sign * thirds / 3) * 1000) / 1000
}

function exposureBiasToXml(ev: number): string {
  const thirds = Math.round(ev * 3)
  if (thirds === 0) return '0'
  if (thirds === 6) return 'P2P0' // X RAW Studio quirk (libfuji/fp/src/data.c:188)
  const sign = thirds < 0 ? 'M' : 'P'
  const absThirds = Math.abs(thirds)
  const whole = Math.floor(absThirds / 3)
  const rem = absThirds % 3
  const frac = rem === 0 ? '00' : rem === 1 ? '33' : '67'
  return `${sign}${whole}P${frac}`
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Extract direct child tag values and PropertyGroup attributes from X RAW Studio XML. */
function extractPropertyGroup(xml: string): {
  label: string
  device: string
  tags: Record<string, string>
} | null {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    if (doc.querySelector('parsererror')) return null
    const pg = doc.querySelector('ConversionProfile > PropertyGroup') ?? doc.querySelector('PropertyGroup')
    if (!pg) return null
    const tags: Record<string, string> = {}
    for (const child of Array.from(pg.children)) {
      if (child.tagName === 'RejectedValue') continue
      tags[child.tagName] = (child.textContent ?? '').trim()
    }
    return {
      label: pg.getAttribute('label') ?? '',
      device: pg.getAttribute('device') ?? '',
      tags,
    }
  }

  // Pure-TS fallback for Node.js tests (no DOMParser)
  const pgOpen = xml.match(/<PropertyGroup\b([^>]*)>([\s\S]*?)<\/PropertyGroup>/i)
  if (!pgOpen) return null
  const attrs = pgOpen[1]
  // Strip nested <RejectedValue>...</RejectedValue> blocks before scanning direct tags
  const body = pgOpen[2].replace(/<RejectedValue\b[^>]*>[\s\S]*?<\/RejectedValue>/gi, '')
  const attrVal = (name: string): string => {
    const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
    return m ? decodeXmlEntities(m[1]) : ''
  }
  const tags: Record<string, string> = {}
  const tagRe = /<([A-Za-z0-9_]+)(?:\s[^>]*)?>([^<]*)<\/\1>/g
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(body)) !== null) {
    tags[m[1]] = decodeXmlEntities(m[2].trim())
  }
  return {
    label: attrVal('label'),
    device: attrVal('device'),
    tags,
  }
}

/**
 * Parse a Fujifilm X RAW Studio .FP1 / .FP2 / .FP3 XML string into a FilmKit preset.
 * Returns null if the XML is not a valid ConversionProfile/PropertyGroup document.
 */
export function parseFpXml(xml: string, fallbackName = 'Imported FP'): FpXmlPreset | null {
  if (!xml || !xml.includes('PropertyGroup')) return null
  const pg = extractPropertyGroup(xml)
  if (!pg) return null

  const { tags } = pg
  const partial: Partial<PresetUIValues> = {}

  if (tags.FilmSimulation && tags.FilmSimulation in XML_TO_FILM_SIM) {
    partial.filmSimulation = XML_TO_FILM_SIM[tags.FilmSimulation]
  }

  if (tags.DynamicRange) {
    const dr = tags.DynamicRange.replace(/^DR/i, '')
    if (dr === '100') partial.dynamicRange = 1
    else if (dr === '200') partial.dynamicRange = 2
    else if (dr === '400') partial.dynamicRange = 3
  }

  if (tags.WideDRange) {
    const w = tags.WideDRange.toUpperCase()
    if (w === '0' || w === 'OFF') partial.dRangePriority = DRangePriority.Off
    else if (w === 'P1' || w === '1' || w === 'WEAK') partial.dRangePriority = DRangePriority.Weak
    else if (w === 'P2' || w === '2' || w === 'STRONG') partial.dRangePriority = DRangePriority.Strong
    else if (w === 'P3' || w === '3' || w === 'PLUS' || w === 'HDR') partial.dRangePriority = DRangePriority.Plus
  }

  if (tags.GrainEffect) {
    const g = tags.GrainEffect.toUpperCase()
    const sz = (tags.GrainEffectSize ?? 'SMALL').toUpperCase()
    if (g === 'OFF') partial.grainEffect = GrainEffect.Off
    else if (g === 'WEAK') partial.grainEffect = sz === 'LARGE' ? GrainEffect.WeakLarge : GrainEffect.WeakSmall
    else if (g === 'STRONG') partial.grainEffect = sz === 'LARGE' ? GrainEffect.StrongLarge : GrainEffect.StrongSmall
  }

  const cce = parseEffectLevel(tags.ChromeEffect)
  if (cce !== undefined) partial.colorChrome = cce

  const ccb = parseEffectLevel(tags.ColorChromeBlue)
  if (ccb !== undefined) partial.colorChromeFxBlue = ccb

  const sse = parseEffectLevel(tags.SmoothSkinEffect)
  if (sse !== undefined) partial.smoothSkin = sse

  if (tags.WBShootCond?.toUpperCase() === 'ON') {
    partial.whiteBalance = WBMode.AsShot
  } else if (tags.WhiteBalance && tags.WhiteBalance in XML_TO_WB) {
    partial.whiteBalance = XML_TO_WB[tags.WhiteBalance]
  }

  if (tags.WBColorTemp) {
    const k = parseInt(tags.WBColorTemp.replace(/K$/i, ''), 10)
    if (Number.isFinite(k) && k >= 2500) {
      partial.wbColorTemp = nearestKelvinPreset(k)
    }
  }

  const numField = (raw: string | undefined): number | undefined => {
    if (!raw) return undefined
    const n = parseFloat(raw)
    return Number.isFinite(n) ? n : undefined
  }

  const wbR = numField(tags.WBShiftR)
  if (wbR !== undefined) partial.wbShiftR = Math.round(wbR)
  const wbB = numField(tags.WBShiftB)
  if (wbB !== undefined) partial.wbShiftB = Math.round(wbB)

  const hi = numField(tags.HighlightTone)
  if (hi !== undefined) partial.highlightTone = hi
  const sh = numField(tags.ShadowTone)
  if (sh !== undefined) partial.shadowTone = sh

  const col = numField(tags.Color)
  if (col !== undefined) partial.color = Math.round(col)
  const wc = numField(tags.BlackImageTone)
  if (wc !== undefined) partial.monoWC = Math.round(wc)
  const mg = numField(tags.MonochromaticColor_RG)
  if (mg !== undefined) partial.monoMG = Math.round(mg)

  const sharp = numField(tags.Sharpness)
  if (sharp !== undefined) partial.sharpness = Math.round(sharp)
  const nr = numField(tags.NoisReduction)
  if (nr !== undefined) partial.noiseReduction = Math.round(nr)
  const clarity = numField(tags.Clarity)
  if (clarity !== undefined) partial.clarity = Math.round(clarity)

  if (tags.ExposureBias !== undefined && tags.ExposureBias !== '') {
    partial.exposure = parseExposureBias(tags.ExposureBias)
  }

  const values = sanitizePresetValues({ ...PRESET_DEFAULTS, ...partial })
  const rawName = pg.label.trim() || (tags.SourceFileName ? tags.SourceFileName.replace(/\.raf$/i, '') : '') || fallbackName
  return {
    name: sanitizePresetName(rawName),
    device: pg.device,
    values,
    sourceFileName: tags.SourceFileName || undefined,
  }
}

/** Serialize a FilmKit preset to a Fujifilm X RAW Studio .FP1 XML document. */
export function serializeFp1Xml(
  name: string,
  values: Readonly<PresetUIValues>,
  device = 'X-T5',
  iopCode = 'FA179502',
): string {
  const safeDevice = escapeXml(device || 'X-T5')
  const safeLabel = escapeXml(sanitizePresetName(name))
  const safeIop = escapeXml(iopCode || 'FA179502')
  const dr = values.dynamicRange === 3 ? '400' : values.dynamicRange === 2 ? '200' : '100'
  const wdr = values.dRangePriority === DRangePriority.Plus ? 'P3'
    : values.dRangePriority === DRangePriority.Strong ? 'P2'
    : values.dRangePriority === DRangePriority.Weak ? 'P1' : '0'
  const filmSim = FILM_SIM_TO_XML[values.filmSimulation] ?? 'Provia'

  let grain = 'OFF'
  let grainSize = 'SMALL'
  if (values.grainEffect === GrainEffect.WeakSmall) { grain = 'WEAK'; grainSize = 'SMALL' }
  else if (values.grainEffect === GrainEffect.StrongSmall) { grain = 'STRONG'; grainSize = 'SMALL' }
  else if (values.grainEffect === GrainEffect.WeakLarge) { grain = 'WEAK'; grainSize = 'LARGE' }
  else if (values.grainEffect === GrainEffect.StrongLarge) { grain = 'STRONG'; grainSize = 'LARGE' }

  const isAsShot = values.whiteBalance === WBMode.AsShot
  const wbShootCond = isAsShot ? 'ON' : 'OFF'
  // Real X RAW Studio .FP1/.FP2/.FP3 files always write INVALID when WBShootCond=ON
  const wbXml = isAsShot ? 'INVALID' : (WB_TO_XML[values.whiteBalance] ?? 'Auto')
  const wbTemp = values.whiteBalance === WBMode.ColorTemp ? `${values.wbColorTemp}K` : '0K'

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ConversionProfile application="XRFC" version="1.10.0.0">',
    `    <PropertyGroup device="${safeDevice}" version="${safeDevice}_0100" label="${safeLabel}">`,
    '        <SerialNumber></SerialNumber>',
    '        <TetherRAWConditonCode></TetherRAWConditonCode>',
    '        <Editable>TRUE</Editable>',
    '        <SourceFileName/>',
    '        <Fileerror>NONE</Fileerror>',
    '        <RotationAngle>0</RotationAngle>',
    '        <StructVer>65536</StructVer>',
    `        <IOPCode>${safeIop}</IOPCode>`,
    '        <ShootingCondition>OFF</ShootingCondition>',
    '        <FileType>JPG</FileType>',
    '        <ImageSize>L3x2</ImageSize>',
    '        <ImageQuality>Fine</ImageQuality>',
    `        <ExposureBias>${exposureBiasToXml(values.exposure)}</ExposureBias>`,
    `        <DynamicRange>${dr}</DynamicRange>`,
    `        <WideDRange>${wdr}</WideDRange>`,
    `        <FilmSimulation>${filmSim}</FilmSimulation>`,
    `        <BlackImageTone>${values.monoWC}</BlackImageTone>`,
    `        <MonochromaticColor_RG>${values.monoMG}</MonochromaticColor_RG>`,
    `        <GrainEffect>${grain}</GrainEffect>`,
    `        <GrainEffectSize>${grainSize}</GrainEffectSize>`,
    `        <ChromeEffect>${effectToXml(values.colorChrome)}</ChromeEffect>`,
    `        <ColorChromeBlue>${effectToXml(values.colorChromeFxBlue)}</ColorChromeBlue>`,
    `        <SmoothSkinEffect>${effectToXml(values.smoothSkin)}</SmoothSkinEffect>`,
    `        <WBShootCond>${wbShootCond}</WBShootCond>`,
    `        <WhiteBalance>${wbXml}</WhiteBalance>`,
    `        <WBShiftR>${values.wbShiftR}</WBShiftR>`,
    `        <WBShiftB>${values.wbShiftB}</WBShiftB>`,
    `        <WBColorTemp>${wbTemp}</WBColorTemp>`,
    `        <HighlightTone>${values.highlightTone}</HighlightTone>`,
    `        <ShadowTone>${values.shadowTone}</ShadowTone>`,
    `        <Color>${values.color}</Color>`,
    `        <Sharpness>${values.sharpness}</Sharpness>`,
    `        <NoisReduction>${values.noiseReduction}</NoisReduction>`,
    `        <Clarity>${values.clarity}</Clarity>`,
    '        <LensModulationOpt>ON</LensModulationOpt>',
    '        <ColorSpace>sRGB</ColorSpace>',
    '        <HDR/>',
    '    </PropertyGroup>',
    '</ConversionProfile>',
    '',
  ].join('\n')
}
