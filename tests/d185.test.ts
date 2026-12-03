import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  D185Idx,
  D185_NUM_PARAMS,
  D185_PARAMS_OFFSET,
  D185_STANDARD_SIZE,
  getCapturedMaxDR,
  isXProcessor5,
  patchProfile,
  readD185Param,
  readIOPCode,
} from '../src/profile/d185.ts'
import {
  CONTAINER_INFO,
  ColorChrome,
  ColorChromeFxBlue,
  ColorSpace,
  DRangePriority,
  FileType,
  FilmSim,
  GrainEffect,
  ImageQuality,
  ImageSize,
  LensModOpt,
  SLOT_DRP_AUTO,
  SLOT_DR_AUTO,
  SmoothSkin,
  WBMode,
  WBShootCond,
  WB_KELVIN_PRESETS,
  detectImageContainer,
  evThirdStepToMillistops,
  nearestKelvinPreset,
  snapExposureBias,
} from '../src/profile/enums.ts'
import {
  NR_ENCODE,
  cameraProfileToUIValues,
  translatePresetToUI,
  translateUIToPresetProps,
  PRESET_DEFAULTS,
} from '../src/profile/preset-translate.ts'

/** Build a synthetic d185 profile with a given IOPCode, base DR/WideDR, and optional byte size. */
function makeBaseProfile(
  iopCode = 'FA179502',
  baseDR = 100,
  baseWideDR = 0,
  size = D185_STANDARD_SIZE,
): Uint8Array {
  const buf = new Uint8Array(size)
  const view = new DataView(buf.buffer)
  if (size >= 2) view.setUint16(0, Math.min(D185_NUM_PARAMS, Math.floor(Math.max(0, size - D185_PARAMS_OFFSET) / 4)), true)
  if (size >= 3 + iopCode.length * 2) {
    buf[2] = iopCode.length
    for (let i = 0; i < iopCode.length; i++) {
      view.setUint16(3 + i * 2, iopCode.charCodeAt(i), true)
    }
  }
  const setIfFits = (idx: number, val: number) => {
    const pos = D185_PARAMS_OFFSET + idx * 4
    if (pos + 4 <= size) view.setInt32(pos, val, true)
  }
  setIfFits(D185Idx.DynamicRange, baseDR)
  setIfFits(D185Idx.WideDRange, baseWideDR)
  return buf
}

describe('d185 header layout, IOPCode, and truncated profile handling', () => {
  it('uses fixed 0x201 parameter offset and 629-byte standard profile size', () => {
    assert.equal(D185_PARAMS_OFFSET, 0x201)
    assert.equal(D185_NUM_PARAMS, 29)
    assert.equal(D185_STANDARD_SIZE, 629)
  })

  it('reads IOPCode and identifies X-Processor 5 cameras accurately', () => {
    assert.equal(readIOPCode(makeBaseProfile('FA179502')), 'FA179502')
    assert.equal(isXProcessor5(makeBaseProfile('FA179502')), true)
    assert.equal(isXProcessor5(makeBaseProfile('FA179501')), true)
    assert.equal(isXProcessor5(makeBaseProfile('FA161200')), false)
    assert.equal(readIOPCode(new Uint8Array(3)), null)
    assert.equal(isXProcessor5(new Uint8Array(3)), false)
  })

  it('safely reads truncated profiles and expands output to 629 bytes while preserving header & untouched slots', () => {
    // Truncated 601-byte profile (only 22 params instead of 29)
    const truncated = makeBaseProfile('FA179502', 200, 0, 601)
    const view = new DataView(truncated.buffer)
    view.setInt32(D185_PARAMS_OFFSET + D185Idx.ShootingCondition * 4, 42, true)

    assert.equal(readD185Param(truncated, D185Idx.DynamicRange), 200)
    assert.equal(readD185Param(truncated, D185Idx.Clarity), 0) // out of bounds → 0

    const patched = patchProfile(truncated, { clarity: 3 })
    assert.equal(patched.length, D185_STANDARD_SIZE)
    assert.equal(new DataView(patched.buffer).getUint16(0, true), D185_NUM_PARAMS)
    assert.equal(readIOPCode(patched), 'FA179502')
    assert.equal(readD185Param(patched, D185Idx.ShootingCondition), 42)
    assert.equal(readD185Param(patched, D185Idx.Clarity), 30)
  })
})

describe('d185 capture-DR guard & D-Range Priority clamping', () => {
  it('computes getCapturedMaxDR from base DynamicRange and WideDRange', () => {
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 0, 0)), 100)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 100, 0)), 100)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 200, 0)), 200)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 400, 0)), 400)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 100, DRangePriority.Weak)), 200)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 100, DRangePriority.Strong)), 400)
    assert.equal(getCapturedMaxDR(makeBaseProfile('FA179502', 100, DRangePriority.Plus)), 800)
  })

  it('supports symmetric HDR800+ (Plus) editing on HDR800+ RAFs while clamping on non-HDR RAFs', () => {
    const hdrRaf = makeBaseProfile('FA179502', 100, DRangePriority.Plus)
    // Preserves Plus (3) both implicitly and explicitly, zeroing highlight/shadow tones
    const explicit = patchProfile(hdrRaf, {
      wideDRange: DRangePriority.Plus,
      highlightTone: 2,
      shadowTone: -2,
    })
    assert.equal(readD185Param(explicit, D185Idx.WideDRange), DRangePriority.Plus)
    assert.equal(readD185Param(explicit, D185Idx.HighlightTone), 0)
    assert.equal(readD185Param(explicit, D185Idx.ShadowTone), 0)

    // Allows stepping down to Strong or Off on an HDR RAF
    const steppedOff = patchProfile(hdrRaf, { wideDRange: DRangePriority.Off, highlightTone: 1.5 })
    assert.equal(readD185Param(steppedOff, D185Idx.WideDRange), DRangePriority.Off)
    assert.equal(readD185Param(steppedOff, D185Idx.HighlightTone), 15)

    // Clamps Plus (3) down to Strong (2) on a non-HDR DR400 RAF
    const dr400 = makeBaseProfile('FA179502', 400, 0)
    const clamped = patchProfile(dr400, { wideDRange: DRangePriority.Plus })
    assert.equal(readD185Param(clamped, D185Idx.WideDRange), DRangePriority.Strong)
  })

  it('prevents DR200/DR400 and DR-P Weak/Strong on DR100 RAFs and preserves tones post-clamp', () => {
    const dr100 = makeBaseProfile('FA179502', 100, 0)
    const patched = patchProfile(dr100, {
      wideDRange: DRangePriority.Strong,
      dynamicRange: 3, // DR400
      highlightTone: 2,
      shadowTone: -3,
    })
    assert.equal(readD185Param(patched, D185Idx.WideDRange), DRangePriority.Off)
    assert.equal(readD185Param(patched, D185Idx.DynamicRange), 100)
    assert.equal(readD185Param(patched, D185Idx.HighlightTone), 20)
    assert.equal(readD185Param(patched, D185Idx.ShadowTone), -20) // clamped to -2.0 min
  })

  it('caps DR400 → DR200 and DR-P Strong → Weak on DR200 RAFs and zeroes tones when Weak is active', () => {
    const dr200 = makeBaseProfile('FA179502', 200, 0)

    const drOnly = patchProfile(dr200, { dynamicRange: 3 }) // request DR400
    assert.equal(readD185Param(drOnly, D185Idx.DynamicRange), 200)

    const drpStrong = patchProfile(dr200, {
      wideDRange: DRangePriority.Strong,
      dynamicRange: 1, // should be inhibited when WideDRange is active
      highlightTone: 3,
      shadowTone: -2,
    })
    assert.equal(readD185Param(drpStrong, D185Idx.WideDRange), DRangePriority.Weak)
    assert.equal(readD185Param(drpStrong, D185Idx.DynamicRange), 200) // untouched from base
    assert.equal(readD185Param(drpStrong, D185Idx.HighlightTone), 0)
    assert.equal(readD185Param(drpStrong, D185Idx.ShadowTone), 0)
  })

  it('allows DR400 and DR-P Strong on DR400 RAFs and zeroes tones', () => {
    const dr400 = makeBaseProfile('FA179502', 400, 0)
    const patched = patchProfile(dr400, {
      wideDRange: DRangePriority.Strong,
      highlightTone: 2,
      shadowTone: 2,
    })
    assert.equal(readD185Param(patched, D185Idx.WideDRange), DRangePriority.Strong)
    assert.equal(readD185Param(patched, D185Idx.HighlightTone), 0)
    assert.equal(readD185Param(patched, D185Idx.ShadowTone), 0)
  })

  it('round-trips HDR DR800 (DynRange.DR800 = 4) in d185 and clamps to DR400 in C1-C7 slots', () => {
    const hdrBase = makeBaseProfile('FA179502', 800, 0)
    assert.equal(getCapturedMaxDR(hdrBase), 800)

    const uiVals = cameraProfileToUIValues(hdrBase)
    assert.equal(uiVals.dynamicRange, 4)

    const patchedHdr = patchProfile(hdrBase, { dynamicRange: 4, wideDRange: DRangePriority.Off })
    assert.equal(readD185Param(patchedHdr, D185Idx.DynamicRange), 800)

    // Non-HDR DR400 RAF clamps DR800 request down to 400
    const dr400Base = makeBaseProfile('FA179502', 400, 0)
    const patchedDr400 = patchProfile(dr400Base, { dynamicRange: 4, wideDRange: DRangePriority.Off })
    assert.equal(readD185Param(patchedDr400, D185Idx.DynamicRange), 400)
  })
})

describe('d185 WBShootCond, Kelvin snapping, and exact 1/3-stop EV codes', () => {
  it('sets WBShootCond On for AsShot and Off for manual WB modes', () => {
    const base = makeBaseProfile('FA179502', 100, 0)

    const asShot = patchProfile(base, { whiteBalance: WBMode.AsShot })
    assert.equal(readD185Param(asShot, D185Idx.WBShootCond), WBShootCond.On)
    assert.equal(readD185Param(asShot, D185Idx.WhiteBalance), WBMode.AsShot)

    const colorTemp = patchProfile(base, {
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 6500, // snaps to 6300
      wbShiftR: 3,
      wbShiftB: -5,
    })
    assert.equal(readD185Param(colorTemp, D185Idx.WBShootCond), WBShootCond.Off)
    assert.equal(readD185Param(colorTemp, D185Idx.WhiteBalance), WBMode.ColorTemp)
    assert.equal(readD185Param(colorTemp, D185Idx.WBColorTemp), 6300)
    assert.equal(readD185Param(colorTemp, D185Idx.WBShiftR), 3)
    assert.equal(readD185Param(colorTemp, D185Idx.WBShiftB), -5)
  })

  it('snaps arbitrary Kelvin temperatures to exact WB_KELVIN_PRESETS', () => {
    assert.equal(nearestKelvinPreset(1000), 2500)
    assert.equal(nearestKelvinPreset(2500), 2500)
    assert.equal(nearestKelvinPreset(5500), 5600)
    assert.equal(nearestKelvinPreset(6500), 6300)
    assert.equal(nearestKelvinPreset(15000), 10000)
    for (const k of WB_KELVIN_PRESETS) {
      assert.equal(nearestKelvinPreset(k), k)
    }
  })

  it('produces exact 1/3-stop EV millistop codes and clamps to ±3 EV', () => {
    assert.equal(evThirdStepToMillistops(0), 0)
    assert.equal(evThirdStepToMillistops(1), 333)
    assert.equal(evThirdStepToMillistops(2), 667)
    assert.equal(evThirdStepToMillistops(3), 1000)
    assert.equal(evThirdStepToMillistops(-1), -333)
    assert.equal(evThirdStepToMillistops(-2), -667)
    assert.equal(evThirdStepToMillistops(99), 3000)
    assert.equal(evThirdStepToMillistops(-99), -3000)

    assert.equal(snapExposureBias(300), 333)
    assert.equal(snapExposureBias(700), 667)
    assert.equal(snapExposureBias(-650), -667)

    const base = makeBaseProfile('FA179502')
    const patched = patchProfile(base, { exposureBias: 650 })
    assert.equal(readD185Param(patched, D185Idx.ExposureBias), 667)
  })
})

describe('d185 X-Processor 5 vs pre-XP5 tone & mono clamping and output params', () => {
  it('clamps tones to -2..+4 (half-steps) and allows ±18 monoWC/MG on X-Processor 5 cameras', () => {
    const xp5 = makeBaseProfile('FA179502', 100, 0)
    const patched = patchProfile(xp5, {
      filmSimulation: FilmSim.Acros,
      highlightTone: -4,
      shadowTone: -1.5,
      monoWC: 18,
      monoMG: -18,
      color: 4, // ignored for monochrome sims
    })
    assert.equal(readD185Param(patched, D185Idx.HighlightTone), -20)
    assert.equal(readD185Param(patched, D185Idx.ShadowTone), -15)
    assert.equal(readD185Param(patched, D185Idx.BlackImageTone), 180)
    assert.equal(readD185Param(patched, D185Idx.MonochromaticRG), -180)
    assert.equal(readD185Param(patched, D185Idx.Color), 0) // untouched
  })

  it('clamps tones to -2..+4 and monoWC/MG to ±9 on pre-XP5 cameras', () => {
    const xp4 = makeBaseProfile('FA161200', 100, 0)
    const patched = patchProfile(xp4, {
      filmSimulation: FilmSim.Monochrome,
      highlightTone: -4,
      shadowTone: -3.5,
      monoWC: 18,
      monoMG: -18,
    })
    assert.equal(readD185Param(patched, D185Idx.HighlightTone), -20)
    assert.equal(readD185Param(patched, D185Idx.ShadowTone), -20)
    assert.equal(readD185Param(patched, D185Idx.BlackImageTone), 90)
    assert.equal(readD185Param(patched, D185Idx.MonochromaticRG), -90)
  })

  it('leaves monoWC/MG slots untouched on color sims and writes FileType/ImageSize/ImageQuality/ColorSpace/LMO', () => {
    const base = makeBaseProfile('FA179502', 100, 0)
    const view = new DataView(base.buffer)
    view.setInt32(D185_PARAMS_OFFSET + D185Idx.BlackImageTone * 4, 777, true)
    view.setInt32(D185_PARAMS_OFFSET + D185Idx.MonochromaticRG * 4, 888, true)

    const patched = patchProfile(base, {
      filmSimulation: FilmSim.ClassicChrome,
      color: 3,
      monoWC: 10,
      monoMG: -10,
      sharpness: -2,
      noiseReduction: -4,
      clarity: 5,
      grainEffect: GrainEffect.StrongLarge,
      colorChromeEffect: ColorChrome.Strong,
      colorChromeFxBlue: ColorChromeFxBlue.Weak,
      smoothSkinEffect: SmoothSkin.Weak,
      fileType: FileType.TIFF16,
      imageSize: ImageSize.M_16x9,
      imageQuality: ImageQuality.Normal,
      colorSpace: ColorSpace.AdobeRGB,
      lensModulationOpt: 2,
    })

    assert.equal(readD185Param(patched, D185Idx.Color), 30)
    assert.equal(readD185Param(patched, D185Idx.BlackImageTone), 777) // untouched on color sim
    assert.equal(readD185Param(patched, D185Idx.MonochromaticRG), 888)
    assert.equal(readD185Param(patched, D185Idx.Sharpness), -20)
    assert.equal(readD185Param(patched, D185Idx.NoiseReduction), NR_ENCODE[-4])
    assert.equal(readD185Param(patched, D185Idx.Clarity), 50)
    assert.equal(readD185Param(patched, D185Idx.GrainEffect), 5)
    assert.equal(readD185Param(patched, D185Idx.ColorChrome), 3)
    assert.equal(readD185Param(patched, D185Idx.CCFxBlue), 2)
    assert.equal(readD185Param(patched, D185Idx.SmoothSkin), 2)
    assert.equal(readD185Param(patched, D185Idx.FileType), FileType.TIFF16)
    assert.equal(readD185Param(patched, D185Idx.ImageSize), ImageSize.M_16x9)
    assert.equal(readD185Param(patched, D185Idx.ImageQuality), ImageQuality.Normal)
    assert.equal(readD185Param(patched, D185Idx.ColorSpace), ColorSpace.AdobeRGB)
    assert.equal(readD185Param(patched, D185Idx.LensModulationOpt), 2)
  })
})

describe('cameraProfileToUIValues & detectImageContainer', () => {
  it('round-trips a patched d185 profile back to PresetUIValues', () => {
    const base = makeBaseProfile('FA179502', 400, 0)
    const patched = patchProfile(base, {
      filmSimulation: FilmSim.ClassicNeg,
      dynamicRange: 2,
      grainEffect: GrainEffect.WeakLarge,
      smoothSkinEffect: SmoothSkin.Strong,
      colorChromeEffect: ColorChrome.Strong,
      colorChromeFxBlue: ColorChromeFxBlue.Weak,
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 5900,
      wbShiftR: 2,
      wbShiftB: -4,
      highlightTone: -1.5,
      shadowTone: 1.5,
      color: 2,
      sharpness: -1,
      noiseReduction: -3,
      clarity: -2,
      exposureBias: 333,
    })

    const ui = cameraProfileToUIValues(patched)
    assert.equal(ui.filmSimulation, FilmSim.ClassicNeg)
    assert.equal(ui.dynamicRange, 2)
    assert.equal(ui.grainEffect, GrainEffect.WeakLarge)
    assert.equal(ui.smoothSkin, SmoothSkin.Strong)
    assert.equal(ui.colorChrome, ColorChrome.Strong)
    assert.equal(ui.colorChromeFxBlue, ColorChromeFxBlue.Weak)
    assert.equal(ui.whiteBalance, WBMode.ColorTemp)
    assert.equal(ui.wbColorTemp, 5900)
    assert.equal(ui.wbShiftR, 2)
    assert.equal(ui.wbShiftB, -4)
    assert.equal(ui.highlightTone, -1.5)
    assert.equal(ui.shadowTone, 1.5)
    assert.equal(ui.color, 2)
    assert.equal(ui.sharpness, -1)
    assert.equal(ui.noiseReduction, -3)
    assert.equal(ui.clarity, -2)
    assert.equal(ui.exposure, 0.333)
  })

  it('detects JPEG, TIFF (LE & BE), and HEIF containers from magic bytes', () => {
    assert.equal(detectImageContainer(new Uint8Array([0xFF, 0xD8, 0xFF, 0xE1])), 'jpeg')
    assert.equal(detectImageContainer(new Uint8Array([0x49, 0x49, 0x2A, 0x00])), 'tiff')
    assert.equal(detectImageContainer(new Uint8Array([0x4D, 0x4D, 0x00, 0x2A])), 'tiff')
    assert.equal(
      detectImageContainer(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])),
      'heif',
    )
    assert.equal(detectImageContainer(new Uint8Array([0x00, 0x01, 0x02])), null)
    assert.equal(CONTAINER_INFO.jpeg.ext, '.jpg')
    assert.equal(CONTAINER_INFO.tiff.ext, '.tif')
    assert.equal(CONTAINER_INFO.heif.ext, '.heif')
  })

  it('translateUIToPresetProps places D19C immediately after D199 only for ColorTemp WB', () => {
    const ctProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.ClassicChrome,
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 6500,
    })
    const wbIdx = ctProps.findIndex(p => p.id === 0xD199)
    assert.ok(wbIdx >= 0)
    assert.equal(ctProps[wbIdx + 1]?.id, 0xD19C)
    const ctVal = new DataView(ctProps[wbIdx + 1]!.bytes.buffer).getUint16(0, true)
    assert.equal(ctVal, 6500) // arbitrary 2500K–10000K preserved in 0xD19C

    const autoProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.Acros,
      whiteBalance: WBMode.Auto,
      monoWC: 3,
      monoMG: 0,
    })
    assert.equal(autoProps.some(p => p.id === 0xD19C), false)
    assert.equal(autoProps.some(p => p.id === 0xD19F), false) // no Color on mono
    assert.equal(autoProps.some(p => p.id === 0xD193), true)  // monoWC included
    assert.equal(autoProps.some(p => p.id === 0xD194), true)  // monoMG=0 included (valid on X-T5 4.32)

    // Round-trip NR encoding through translatePresetToUI
    const decoded = translatePresetToUI([
      { id: 0xD1A1, name: 'HighIsoNR', bytes: new Uint8Array([0x00, 0x80]), value: -32768 },
    ])
    assert.equal(decoded.noiseReduction, -4)
  })

  it('handles Sepia (no Color, no MonoWC/MG), pre-XP5 integer tone rounding, and DR-P Off with baseDR=0', () => {
    // Sepia must omit Color (0xD19F), MonoWC (0xD193), and MonoMG (0xD194)
    const sepiaProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.Sepia,
      color: 3,
      monoWC: 5,
      monoMG: -4,
    })
    assert.equal(sepiaProps.some(p => p.id === 0xD19F), false)
    assert.equal(sepiaProps.some(p => p.id === 0xD193), false)
    assert.equal(sepiaProps.some(p => p.id === 0xD194), false)

    // Pre-XP5 cameras round half-step tones to whole integer steps (never ±15)
    const preXp5 = makeBaseProfile('FF159502', 100, 0)
    const rounded = patchProfile(preXp5, { highlightTone: -1.5, shadowTone: 1.5 })
    assert.equal(readD185Param(rounded, D185Idx.HighlightTone), -10)
    assert.equal(readD185Param(rounded, D185Idx.ShadowTone), 20)

    // Turning DR-P Off (wideDRange: 0) when base profile had DynamicRange=0 writes explicit 100
    const drpBase = makeBaseProfile('FA179502', 0, 2)
    const drpOff = patchProfile(drpBase, { wideDRange: 0 })
    assert.equal(readD185Param(drpOff, D185Idx.DynamicRange), 100)
  })

  it('translateUIToPresetProps omits non-slot props (D18E/D18F/D1A3/D1A4/D1A5) and gates DR/tones on D191', () => {
    const offProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      dRangePriority: 0,
      dynamicRange: 2,
      highlightTone: 1,
      shadowTone: -1,
    })
    const ids = offProps.map(p => p.id)
    for (const forbidden of [0xD18E, 0xD18F, 0xD1A3, 0xD1A4, 0xD1A5]) {
      assert.equal(ids.includes(forbidden), false, `must not write 0x${forbidden.toString(16)}`)
    }
    assert.ok(ids.indexOf(0xD191) < ids.indexOf(0xD190), 'D191 must precede D190')
    assert.ok(ids.includes(0xD19D) && ids.includes(0xD19E))

    // When D-Range Priority != 0, D190/D19D/D19E are skipped so camera does not reject with 0x201C
    const weakProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      dRangePriority: 1,
      dynamicRange: 2,
      highlightTone: 2,
      shadowTone: -2,
    })
    const weakIds = weakProps.map(p => p.id)
    assert.equal(weakIds.includes(0xD191), true)
    assert.equal(weakIds.includes(0xD190), false)
    assert.equal(weakIds.includes(0xD19D), false)
    assert.equal(weakIds.includes(0xD19E), false)
  })

  it('handles X-T5 4.32 hardware-verified slot encodings: DR Auto (0xFFFF), DR-P Auto (0x8000), Grain 6/7, arbitrary Kelvin, ±9 WB shift, ±18 mono incl. 0, and -2..+4 tones', () => {
    const readU16 = (props: ReturnType<typeof translateUIToPresetProps>, id: number) => {
      const p = props.find(x => x.id === id)
      assert.ok(p, `expected prop 0x${id.toString(16)}`)
      return new DataView(p.bytes.buffer, p.bytes.byteOffset, 2).getUint16(0, true)
    }
    const readI16 = (props: ReturnType<typeof translateUIToPresetProps>, id: number) => {
      const p = props.find(x => x.id === id)
      assert.ok(p, `expected prop 0x${id.toString(16)}`)
      return new DataView(p.bytes.buffer, p.bytes.byteOffset, 2).getInt16(0, true)
    }

    // 1. Decode DR Auto (0xFFFF as int16 -1), DR-P Auto (0x8000 as int16 -32768), Grain 6/7, and 3500K
    const decodedOffSmall = translatePresetToUI([
      { id: 0xD190, name: 'DR', bytes: new Uint8Array([0xFF, 0xFF]), value: -1 },
      { id: 0xD191, name: 'DRP', bytes: new Uint8Array([0x00, 0x80]), value: -32768 },
      { id: 0xD195, name: 'Grain', bytes: new Uint8Array([0x06, 0x00]), value: 6 },
      { id: 0xD19C, name: 'CT', bytes: new Uint8Array([0xAC, 0x0D]), value: 3500 },
      { id: 0xD19D, name: 'HT', bytes: new Uint8Array([0xD8, 0xFF]), value: -40 },
    ])
    assert.equal(decodedOffSmall.dynamicRange, 0)
    assert.equal(decodedOffSmall.dRangePriority, DRangePriority.Auto)
    assert.equal(decodedOffSmall.grainEffect, GrainEffect.Off)
    assert.equal(decodedOffSmall.wbColorTemp, 3500)
    assert.equal(decodedOffSmall.highlightTone, -2)

    const decodedOffLarge = translatePresetToUI([
      { id: 0xD195, name: 'Grain', bytes: new Uint8Array([0x07, 0x00]), value: 7 },
    ])
    assert.equal(decodedOffLarge.grainEffect, GrainEffect.Off)

    // 2. Encode DR Auto (0xFFFF), 3500K, clamped ±9 WB shifts, clamped -2..+4 tones, Grain Off -> 1
    const drAutoProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.ClassicChrome,
      dynamicRange: 0,
      dRangePriority: DRangePriority.Off,
      grainEffect: GrainEffect.Off,
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 3500,
      wbShiftR: 12,
      wbShiftB: -15,
      highlightTone: -4,
      shadowTone: 4.5,
    })
    assert.equal(readU16(drAutoProps, 0xD191), 0)
    assert.equal(readU16(drAutoProps, 0xD190), SLOT_DR_AUTO)
    assert.equal(readU16(drAutoProps, 0xD195), 1)
    assert.equal(readU16(drAutoProps, 0xD19C), 3500)
    assert.equal(readI16(drAutoProps, 0xD19A), 9)
    assert.equal(readI16(drAutoProps, 0xD19B), -9)
    assert.equal(readI16(drAutoProps, 0xD19D), -20)
    assert.equal(readI16(drAutoProps, 0xD19E), 40)

    // Enforce WB order: D199 -> D19C -> D19A -> D19B
    const ids = drAutoProps.map(p => p.id)
    assert.ok(ids.indexOf(0xD199) < ids.indexOf(0xD19C))
    assert.ok(ids.indexOf(0xD19C) < ids.indexOf(0xD19A))
    assert.ok(ids.indexOf(0xD19A) < ids.indexOf(0xD19B))

    // 3. Encode DR-P Auto (0x8000): skips D190, D19D, D19E
    const drpAutoProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      dRangePriority: DRangePriority.Auto,
      dynamicRange: 2,
      highlightTone: 1,
      shadowTone: -1,
    })
    assert.equal(readU16(drpAutoProps, 0xD191), SLOT_DRP_AUTO)
    assert.equal(drpAutoProps.some(p => p.id === 0xD190), false)
    assert.equal(drpAutoProps.some(p => p.id === 0xD19D), false)
    assert.equal(drpAutoProps.some(p => p.id === 0xD19E), false)

    // 4. Encode Mono ±18 including 0, clamping ±25 -> ±180, and skipping D19F
    const monoProps = translateUIToPresetProps({
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.AcrosR,
      monoWC: 25,
      monoMG: 0,
      color: 3,
    })
    assert.equal(readI16(monoProps, 0xD193), 180)
    assert.equal(readI16(monoProps, 0xD194), 0)
    assert.equal(monoProps.some(p => p.id === 0xD19F), false)

    // 5. Slot metadata enum sanity (0xD1A3 LMO, 0xD1A4 ColorSpace)
    assert.equal(LensModOpt.On, 1)
    assert.equal(LensModOpt.Off, 2)
    assert.equal(ColorSpace.sRGB, 1)
    assert.equal(ColorSpace.AdobeRGB, 2)

    // 6. d185 guards: ignore 0xFFFF sentinel in getCapturedMaxDR and treat slot-only DR-P Auto as Off
    const drAutoProfile = makeBaseProfile('FA179502', SLOT_DR_AUTO, 0)
    assert.equal(getCapturedMaxDR(drAutoProfile), 100)
    const dr400 = makeBaseProfile('FA179502', 400, 0)
    const patchedAuto = patchProfile(dr400, { wideDRange: DRangePriority.Auto, highlightTone: 1.5 })
    assert.equal(readD185Param(patchedAuto, D185Idx.WideDRange), DRangePriority.Off)
    assert.equal(readD185Param(patchedAuto, D185Idx.HighlightTone), 15)
  })
})
