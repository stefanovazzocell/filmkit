import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { parseFpXml, serializeFp1Xml } from '../src/profile/fp-xml.ts'
import {
  ColorChrome,
  ColorChromeFxBlue,
  DRangePriority,
  FilmSim,
  GrainEffect,
  SmoothSkin,
  WBMode,
} from '../src/profile/enums.ts'
import { PRESET_DEFAULTS, type PresetUIValues } from '../src/profile/preset-translate.ts'

describe('Fujifilm X RAW Studio .FP1/.FP2/.FP3 XML parser & serializer (fp-xml.ts)', () => {
  it('parses real-format .FP1 XML with WBShootCond=ON (AsShot), NoisReduction, and effects', () => {
    const fp1 = `<?xml version="1.0" encoding="utf-8"?>
<ConversionProfile application="XRFC" version="1.10.0.0">
    <PropertyGroup device="X-T3" version="X-T3_0100" label="Kodachrome 64">
        <SourceFileName/>
        <ExposureBias>P0P67</ExposureBias>
        <DynamicRange>200</DynamicRange>
        <WideDRange>0</WideDRange>
        <FilmSimulation>Classic</FilmSimulation>
        <BlackImageTone>0</BlackImageTone>
        <MonochromaticColor_RG>0</MonochromaticColor_RG>
        <GrainEffect>STRONG</GrainEffect>
        <GrainEffectSize>SMALL</GrainEffectSize>
        <ChromeEffect>STRONG</ChromeEffect>
        <ColorChromeBlue>WEAK</ColorChromeBlue>
        <SmoothSkinEffect>OFF</SmoothSkinEffect>
        <WBShootCond>ON</WBShootCond>
        <WhiteBalance>Auto</WhiteBalance>
        <WBShiftR>2</WBShiftR>
        <WBShiftB>-5</WBShiftB>
        <WBColorTemp>10000K</WBColorTemp>
        <HighlightTone>-1.5</HighlightTone>
        <ShadowTone>2</ShadowTone>
        <Color>2</Color>
        <Sharpness>1</Sharpness>
        <NoisReduction>-4</NoisReduction>
        <Clarity>3</Clarity>
    </PropertyGroup>
</ConversionProfile>`

    const parsed = parseFpXml(fp1)
    assert.ok(parsed)
    assert.equal(parsed.name, 'Kodachrome 64')
    assert.equal(parsed.device, 'X-T3')
    assert.equal(parsed.sourceFileName, undefined)
    assert.equal(parsed.values.filmSimulation, FilmSim.ClassicChrome)
    assert.equal(parsed.values.dynamicRange, 2)
    assert.equal(parsed.values.dRangePriority, DRangePriority.Off)
    assert.equal(parsed.values.grainEffect, GrainEffect.StrongSmall)
    assert.equal(parsed.values.colorChrome, ColorChrome.Strong)
    assert.equal(parsed.values.colorChromeFxBlue, ColorChromeFxBlue.Weak)
    assert.equal(parsed.values.smoothSkin, SmoothSkin.Off)
    assert.equal(parsed.values.whiteBalance, WBMode.AsShot) // WBShootCond=ON overrides Auto
    assert.equal(parsed.values.wbShiftR, 2)
    assert.equal(parsed.values.wbShiftB, -5)
    assert.equal(parsed.values.wbColorTemp, 10000)
    assert.equal(parsed.values.highlightTone, -1.5)
    assert.equal(parsed.values.shadowTone, 2)
    assert.equal(parsed.values.color, 2)
    assert.equal(parsed.values.sharpness, 1)
    assert.equal(parsed.values.noiseReduction, -4)
    assert.equal(parsed.values.clarity, 3)
    assert.equal(parsed.values.exposure, 0.667)
  })

  it('parses .FP2/.FP3 sidecar XML, derives name from SourceFileName, and ignores <RejectedValue> tags', () => {
    const fp3 = `<?xml version="1.0" encoding="utf-8"?>
<ConversionProfile application="XRFC" version="1.12.0.0">
    <PropertyGroup device="X-T5" version="X-T5_0100" label="">
        <SourceFileName>DSCF6953.RAF</SourceFileName>
        <ExposureBias>M1P33</ExposureBias>
        <DynamicRange>DR400</DynamicRange>
        <WideDRange>P1</WideDRange>
        <FilmSimulation>ClassicNEGA</FilmSimulation>
        <WBShootCond>OFF</WBShootCond>
        <WhiteBalance>Temperature</WhiteBalance>
        <WBColorTemp>6500K</WBColorTemp>
        <HighlightTone>-2</HighlightTone>
        <ShadowTone>1</ShadowTone>
        <Color>3</Color>
        <RejectedValue>
            <Color>-4</Color>
            <HighlightTone>4</HighlightTone>
            <FilmSimulation>Velvia</FilmSimulation>
        </RejectedValue>
    </PropertyGroup>
</ConversionProfile>`

    const parsed = parseFpXml(fp3)
    assert.ok(parsed)
    assert.equal(parsed.name, 'DSCF6953')
    assert.equal(parsed.sourceFileName, 'DSCF6953.RAF')
    assert.equal(parsed.values.filmSimulation, FilmSim.ClassicNeg)
    assert.equal(parsed.values.dynamicRange, 3)
    assert.equal(parsed.values.dRangePriority, DRangePriority.Weak)
    assert.equal(parsed.values.whiteBalance, WBMode.ColorTemp)
    assert.equal(parsed.values.wbColorTemp, 6500) // arbitrary 2500K–10000K preserved
    assert.equal(parsed.values.highlightTone, -2) // NOT overwritten by RejectedValue
    assert.equal(parsed.values.color, 3)          // NOT overwritten by RejectedValue
    assert.equal(parsed.values.exposure, -1.333)
  })

  it('round-trips color and monochrome presets via serializeFp1Xml -> parseFpXml including XML entities', () => {
    const colorPreset: PresetUIValues = {
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.RealaAce,
      dynamicRange: 3,
      dRangePriority: DRangePriority.Strong,
      grainEffect: GrainEffect.WeakLarge,
      colorChrome: ColorChrome.Weak,
      colorChromeFxBlue: ColorChromeFxBlue.Strong,
      smoothSkin: SmoothSkin.Weak,
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 5600,
      wbShiftR: 3,
      wbShiftB: -4,
      highlightTone: -1.5,
      shadowTone: 2.5,
      color: 2,
      sharpness: -1,
      noiseReduction: -3,
      clarity: -2,
      exposure: 0.333,
    }

    const xml = serializeFp1Xml('Portra & "Warm" <Test>', colorPreset, 'X-T5')
    assert.ok(xml.includes('<ChromeEffect>WEAK</ChromeEffect>'))
    assert.ok(xml.includes('<ColorChromeBlue>STRONG</ColorChromeBlue>'))
    assert.ok(xml.includes('<SmoothSkinEffect>WEAK</SmoothSkinEffect>'))
    assert.ok(xml.includes('<ExposureBias>P0P33</ExposureBias>'))

    const decoded = parseFpXml(xml)
    assert.ok(decoded)
    assert.equal(decoded.name, 'Portra & "Warm" <Test>')
    assert.equal(decoded.device, 'X-T5')
    assert.deepEqual(decoded.values, colorPreset)

    const monoPreset: PresetUIValues = {
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.AcrosR,
      dynamicRange: 1,
      whiteBalance: WBMode.AsShot,
      monoWC: 12,
      monoMG: -8,
      exposure: -2,
    }
    const monoXml = serializeFp1Xml('Acros Push', monoPreset, 'X100VI', 'FF159501')
    assert.ok(monoXml.includes('<WBShootCond>ON</WBShootCond>'))
    assert.ok(monoXml.includes('<WhiteBalance>INVALID</WhiteBalance>'))
    assert.ok(monoXml.includes('<IOPCode>FF159501</IOPCode>'))
    assert.ok(monoXml.includes('<ExposureBias>M2P00</ExposureBias>'))
    const monoDecoded = parseFpXml(monoXml)
    assert.ok(monoDecoded)
    assert.deepEqual(monoDecoded.values, monoPreset)

    // +2.0 EV emits X RAW Studio's P2P0 token (libfuji/fp/src/data.c:188)
    const plus2Xml = serializeFp1Xml('Bright', { ...PRESET_DEFAULTS, exposure: 2 }, 'X-T5')
    assert.ok(plus2Xml.includes('<ExposureBias>P2P0</ExposureBias>'))
    assert.equal(parseFpXml(plus2Xml)?.values.exposure, 2)
  })

  it('returns null for empty or non-PropertyGroup XML', () => {
    assert.equal(parseFpXml(''), null)
    assert.equal(parseFpXml('<root><foo>bar</foo></root>'), null)
  })
})
