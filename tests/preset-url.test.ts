import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { buildRecipeShareHash, decodePresetUrl, encodePresetUrl, parseRecipeUrlHash } from '../src/preset-url.ts'
import { DRangePriority, FilmSim, GrainEffect, WBMode } from '../src/profile/enums.ts'
import { PRESET_DEFAULTS, type PresetUIValues } from '../src/profile/preset-translate.ts'

describe('preset-url encoding/decoding', () => {
  it('round-trips every -2..+4 half-step Highlight and Shadow tone value and clamps out-of-range', () => {
    for (let step = -4; step <= 8; step++) {
      const tone = step / 2
      const shadow = Math.max(-2, Math.min(4, tone === 0 ? 0 : -tone))
      const encoded = encodePresetUrl(`Tone ${tone}`, {
        ...PRESET_DEFAULTS,
        highlightTone: tone,
        shadowTone: shadow,
      })
      const decoded = decodePresetUrl(encoded)
      assert.ok(decoded, `failed to decode tone ${tone}`)
      assert.equal(decoded.values.highlightTone, tone)
      assert.equal(decoded.values.shadowTone, shadow)
    }
    // Out-of-range -4 clamps safely to -2
    const clamped = decodePresetUrl(encodePresetUrl('Clamp', { ...PRESET_DEFAULTS, highlightTone: -4, shadowTone: -3.5 }))
    assert.ok(clamped)
    assert.equal(clamped.values.highlightTone, -2)
    assert.equal(clamped.values.shadowTone, -2)
  })

  it('preserves v1 backward compatibility for legacy unsigned 0..12 tone bytes (-2..+4)', () => {
    // Build a raw 24-byte v1 payload by hand with highlightTone = -2 (byte 0) and shadowTone = +4 (byte 12)
    const raw = new Uint8Array(24)
    raw[0] = FilmSim.ClassicChrome
    raw[1] = 2 // DR200
    raw[2] = (GrainEffect.WeakLarge >> 8) & 0xFF
    raw[3] = GrainEffect.WeakLarge & 0xFF
    raw[4] = 1 // smoothSkin
    raw[5] = 2 // colorChrome
    raw[6] = 1 // colorChromeFxBlue
    raw[7] = (WBMode.ColorTemp >> 8) & 0xFF
    raw[8] = WBMode.ColorTemp & 0xFF
    raw[9] = 128 + 3  // wbShiftR = +3
    raw[10] = 128 - 5 // wbShiftB = -5
    raw[11] = (6500 >> 8) & 0xFF // non-preset 6500K should snap to 6300K on decode
    raw[12] = 6500 & 0xFF
    raw[13] = 0  // legacy v1: (-2 * 2 + 4) = 0
    raw[14] = 12 // legacy v1: (+4 * 2 + 4) = 12
    raw[15] = 128 + 2  // color = +2
    raw[16] = 128 - 1  // sharpness = -1
    raw[17] = 128 - 4  // noiseReduction = -4
    raw[18] = 128 - 2  // clarity = -2
    raw[19] = 33       // exposure = +0.3 → snaps to +0.333
    raw[20] = DRangePriority.Weak
    raw[21] = 128 + 9
    raw[22] = 128 - 9
    raw[23] = 0

    const toB64Url = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const nameB64 = toB64Url(new TextEncoder().encode('Legacy v1'))
    const valB64 = toB64Url(raw)

    const decoded = decodePresetUrl(`1.${nameB64}.${valB64}`)
    assert.ok(decoded)
    assert.equal(decoded.name, 'Legacy v1')
    assert.equal(decoded.values.filmSimulation, FilmSim.ClassicChrome)
    assert.equal(decoded.values.dynamicRange, 2)
    assert.equal(decoded.values.grainEffect, GrainEffect.WeakLarge)
    assert.equal(decoded.values.wbColorTemp, 6500)
    assert.equal(decoded.values.highlightTone, -2)
    assert.equal(decoded.values.shadowTone, 4)
    assert.equal(decoded.values.exposure, 0.333)
    assert.equal(decoded.values.dRangePriority, DRangePriority.Weak)
    assert.equal(decoded.values.monoWC, 9)
    assert.equal(decoded.values.monoMG, -9)
  })

  it('round-trips full XP5 preset including UTF-8 name and ±18 mono shifts', () => {
    const values: PresetUIValues = {
      filmSimulation: FilmSim.AcrosR,
      dynamicRange: 3,
      grainEffect: GrainEffect.StrongLarge,
      smoothSkin: 2,
      colorChrome: 2,
      colorChromeFxBlue: 1,
      whiteBalance: WBMode.Daylight,
      wbShiftR: -9,
      wbShiftB: 9,
      wbColorTemp: 5600,
      highlightTone: -2,
      shadowTone: -1.5,
      color: -4,
      sharpness: 4,
      noiseReduction: -4,
      clarity: -5,
      exposure: -0.667,
      dRangePriority: DRangePriority.Off,
      monoWC: 18,
      monoMG: -18,
    }

    const encoded = encodePresetUrl('東京 Acros 🎞️', values)
    const decoded = decodePresetUrl(encoded)
    assert.ok(decoded)
    assert.equal(decoded.name, '東京 Acros 🎞️')
    assert.deepEqual(decoded.values, values)
  })

  it('returns null for malformed, truncated, or unsupported version URLs', () => {
    assert.equal(decodePresetUrl(''), null)
    assert.equal(decodePresetUrl('1.onlytwoparts'), null)
    assert.equal(decodePresetUrl('2.YWJj.AAAAAAAAAAAAAAAAAAAAAA'), null)
    assert.equal(decodePresetUrl('1.YWJj.short'), null)
    assert.equal(decodePresetUrl('1.!!!invalid!!!.!!!invalid!!!'), null)
  })

  it('builds standardized #recipe=<encoded> hashes and parses &-separated params in any order', () => {
    const vals = { ...PRESET_DEFAULTS, filmSimulation: FilmSim.ClassicChrome, color: 2 }
    const hash = buildRecipeShareHash('Street Chrome', vals)
    assert.ok(hash.startsWith('#recipe=1.'))

    const fromNew = parseRecipeUrlHash(hash)
    assert.ok(fromNew)
    assert.equal(fromNew.name, 'Street Chrome')
    assert.deepEqual(fromNew.values, vals)

    // Multi-param &-separated hash in any order + legacy #recipe. / #preset=
    const encoded = encodePresetUrl('Street Chrome', vals)
    const fromMulti = parseRecipeUrlHash(`#remote=abc&recipe=${encoded}&preset=other`)
    assert.ok(fromMulti)
    assert.equal(fromMulti.name, 'Street Chrome')
    assert.deepEqual(fromMulti.values, vals)

    const fromDot = parseRecipeUrlHash(`#recipe.${encoded}`)
    assert.ok(fromDot)
    assert.equal(fromDot.name, 'Street Chrome')

    const legacyHash = `#preset=${encodePresetUrl('Legacy Chrome', vals)}`
    const fromLegacy = parseRecipeUrlHash(legacyHash)
    assert.ok(fromLegacy)
    assert.equal(fromLegacy.name, 'Legacy Chrome')
    assert.deepEqual(fromLegacy.values, vals)

    assert.equal(parseRecipeUrlHash('#other=123'), null)
  })
})
