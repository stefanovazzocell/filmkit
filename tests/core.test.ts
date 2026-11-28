import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { FilmSim, WBMode } from '../src/profile/enums.ts'
import { PRESET_DEFAULTS, sanitizePresetName, sanitizePresetValues } from '../src/profile/preset-translate.ts'
import { parseTextPreset } from '../src/parse-text-preset.ts'
import { PTPReader, packPTPString, parsePTPStringRaw } from '../src/util/binary.ts'
import {
  copyToLocal,
  copyToSlot,
  createStoreFromScan,
  getDirtySlots,
  hasLocalDuplicate,
  type WorkingPreset,
} from '../src/preset-store.ts'

describe('parse-text-preset & sanitization', () => {
  it('parses Fuji X Weekly recipes and guards 1/0 division by zero', () => {
    const res = parseTextPreset([
      'Film Simulation: Classic Chrome',
      'Dynamic Range: DR400',
      'White Balance: 6500K, +2 Red & -4 Blue',
      'Exposure Compensation: +1/3',
      'Highlight: -2',
      'Shadow: +1.5',
    ].join('\n'))
    assert.equal(res.values.filmSimulation, FilmSim.ClassicChrome)
    assert.equal(res.values.dynamicRange, 3)
    assert.equal(res.values.wbColorTemp, 6300) // snapped to nearest Fuji Kelvin preset
    assert.equal(res.values.wbShiftR, 2)
    assert.equal(res.values.wbShiftB, -4)
    assert.equal(res.values.exposure, 0.333)

    const divZero = parseTextPreset('Exposure: 1/0')
    assert.equal(divZero.values.exposure, undefined)
  })

  it('clamps out-of-range values and caps long preset names', () => {
    const safe = sanitizePresetValues({ highlightTone: 99, shadowTone: -99, wbShiftR: 50, clarity: -20 })
    assert.equal(safe.highlightTone, 4)
    assert.equal(safe.shadowTone, -4)
    assert.equal(safe.wbShiftR, 9)
    assert.equal(safe.clarity, -5)
    assert.equal(sanitizePresetName('A'.repeat(100)).length, 64)
  })

  it('rejects Pass 2 false positives on prose and parses WB priority modes & inline shifts', () => {
    const prose = parseTextPreset([
      'Shot on 35mm lens in 1975 Kodachrome style',
      'White Balance: Auto White Priority',
    ].join('\n'))
    assert.equal(prose.values.color, undefined)
    assert.equal(prose.values.sharpness, undefined)
    assert.equal(prose.values.whiteBalance, WBMode.AutoWhitePriority)

    const ambience = parseTextPreset('White Balance: Auto Ambience Priority')
    assert.equal(ambience.values.whiteBalance, WBMode.AmbiencePriority)

    const inlineShift = parseTextPreset('White Balance: Daylight +2 Red & -4 Blue')
    assert.equal(inlineShift.values.whiteBalance, WBMode.Daylight)
    assert.equal(inlineShift.values.wbShiftR, 2)
    assert.equal(inlineShift.values.wbShiftB, -4)
  })
})

describe('PTP binary reader & string packing', () => {
  it('throws RangeError on out-of-bounds PTPReader string/array headers', () => {
    assert.throws(() => new PTPReader(new Uint8Array([50, 0, 0])).str(), RangeError)
    assert.throws(() => new PTPReader(new Uint8Array([0xFF, 0x00, 0x00, 0x00, 0, 0])).u16array(), RangeError)
    assert.throws(() => new PTPReader(new Uint8Array([0xFF, 0x00, 0x00, 0x00, 0, 0])).u32array(), RangeError)
  })

  it('packs UTF-16LE PTP strings with emoji and caps at 254 code units', () => {
    const emojiPacked = packPTPString('A🎞️B')
    assert.equal(emojiPacked[0], 'A🎞️B'.length + 1)
    assert.equal(parsePTPStringRaw(emojiPacked), 'A🎞️B')

    const longPacked = packPTPString('X'.repeat(300))
    assert.equal(longPacked[0], 255) // 254 chars + null
    assert.equal(parsePTPStringRaw(longPacked).length, 254)

    // Must not split a UTF-16 surrogate pair at the 254-code-unit boundary
    const boundaryStr = 'A'.repeat(253) + '🎞' // '🎞' is a 2-unit surrogate pair (U+1F39E)
    const boundaryPacked = packPTPString(boundaryStr)
    const decoded = parsePTPStringRaw(boundaryPacked)
    assert.equal(decoded.length, 253)
    assert.equal(decoded, 'A'.repeat(253))
  })
})

describe('preset-store working copy preservation', () => {
  it('preserves working-copy edits and slot-keyed rawSettings when copying to local or another slot', () => {
    const rawProp = { id: 0xD18C, name: 'FilmSim', bytes: new Uint8Array([0x01, 0x00]), value: 1 }
    const store = createStoreFromScan([
      { slot: 1, name: 'C1 Base', settings: [rawProp] },
      { slot: 2, name: 'C2 Base', settings: [rawProp] },
    ])
    const c1Id = store.slotMap[0]!
    const wc = new Map<string, WorkingPreset>([
      [c1Id, { name: 'Edited', values: { ...PRESET_DEFAULTS, color: 3 } }],
    ])

    const copiedLocal = copyToLocal(store, c1Id, wc)
    assert.ok(copiedLocal)
    assert.equal(store.presets.get(copiedLocal)?.name, 'Edited')
    assert.equal(store.presets.get(copiedLocal)?.values.color, 3)
    assert.equal(hasLocalDuplicate(store, 'Edited', { ...PRESET_DEFAULTS, color: 3 }, wc), true)

    const slotted = copyToSlot(store, c1Id, 1, wc)
    assert.ok(slotted)
    assert.equal(store.presets.get(slotted)?.name, 'Edited')
    assert.deepEqual(getDirtySlots(store, wc), [0, 1])
    // Camera rawSettings are keyed by 0-based slotIndex and preserved across copyToSlot
    assert.deepEqual(store.rawSettings.get(1), [rawProp])
  })
})
