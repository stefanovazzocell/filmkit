import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { buildRecipeCardLines, resolveCardFonts, type RecipeCardOptions } from '../src/export/recipe-card.ts'
import { ColorChrome, FilmSim, GrainEffect, WBMode } from '../src/profile/enums.ts'
import { PRESET_DEFAULTS } from '../src/profile/preset-translate.ts'

describe('Shareable Recipe Card metadata formatter (export/recipe-card.ts)', () => {
  const baseOpts: RecipeCardOptions = {
    theme: 'light',
    border: 'polaroid',
    caption: "Reggie's Portra",
    values: {
      ...PRESET_DEFAULTS,
      filmSimulation: FilmSim.ClassicChrome,
      dynamicRange: 3,
      whiteBalance: WBMode.ColorTemp,
      wbColorTemp: 5600,
      wbShiftR: 2,
      wbShiftB: -4,
      highlightTone: -1,
      shadowTone: 1.5,
      color: 2,
      grainEffect: GrainEffect.WeakSmall,
      colorChrome: ColorChrome.Strong,
      clarity: -2,
    },
    exif: {
      model: 'X-T5',
      lens: 'XF35mmF1.4 R',
      focalLength: 35,
      fNumber: 2,
      exposureTime: 1 / 500,
      iso: 160,
    },
    showFilmSim: true,
    showSettings: true,
    showExif: true,
    showCameraLens: true,
  }

  it('formats full recipe card metadata lines for color simulations', () => {
    const lines = buildRecipeCardLines(baseOpts)
    assert.equal(lines.title, "Reggie's Portra")
    assert.equal(lines.subtitle, 'Classic Chrome')
    assert.ok(lines.settingsLine.includes('DR 400%'))
    assert.ok(lines.settingsLine.includes('WB 5600K (R:+2 B:-4)'))
    assert.ok(lines.settingsLine.includes('H:-1 S:+1.5'))
    assert.ok(lines.settingsLine.includes('Col:+2'))
    assert.ok(lines.settingsLine.includes('Grain Weak Small'))
    assert.ok(lines.settingsLine.includes('CCE Strong'))
    assert.ok(lines.settingsLine.includes('Clr:-2'))
    assert.equal(lines.exifLine, '35mm  ·  f/2  ·  1/500s  ·  ISO 160')
    assert.equal(lines.cameraLine, 'X-T5  ·  XF35mmF1.4 R')
  })

  it('respects custom caption, monochrome Col omission, long exposure formatting, and toggle flags', () => {
    const lines = buildRecipeCardLines({
      ...baseOpts,
      caption: 'Kyoto Rain',
      values: {
        ...PRESET_DEFAULTS,
        filmSimulation: FilmSim.Acros,
        whiteBalance: WBMode.Daylight,
        wbShiftR: 0,
        wbShiftB: 0,
        color: 4,
      },
      exif: {
        model: 'X100VI',
        focalLength: 23,
        fNumber: 8,
        exposureTime: 2.5,
        iso: 125,
      },
    })
    assert.equal(lines.title, 'Kyoto Rain')
    assert.equal(lines.subtitle, 'Acros')
    assert.equal(lines.settingsLine.includes('Col:'), false)
    assert.ok(lines.settingsLine.includes('WB Daylight'))
    assert.equal(lines.settingsLine.includes('(R:'), false)
    assert.equal(lines.exifLine, '23mm  ·  f/8  ·  2.5s  ·  ISO 125')
    assert.equal(lines.cameraLine, 'X100VI')

    const hidden = buildRecipeCardLines({
      ...baseOpts,
      caption: '',
      showFilmSim: false,
      showSettings: false,
      showExif: false,
      showCameraLens: false,
    })
    assert.deepEqual(hidden, {
      title: '',
      subtitle: '',
      settingsLine: '',
      exifLine: '',
      cameraLine: '',
    })
    const blankName = buildRecipeCardLines({
      ...baseOpts,
      theme: 'dark',
      border: 'minimal',
      caption: '   ',
    })
    assert.equal(blankName.title, '')
    assert.equal(blankName.subtitle, 'Classic Chrome')
  })

  it('resolves built-in and sanitized local font stacks', () => {
    const auto = resolveCardFonts('auto')
    assert.ok(auto.titleFont.includes('sans-serif'))
    assert.ok(auto.monoFont.includes('monospace'))

    const serif = resolveCardFonts('serif')
    assert.ok(serif.titleFont.includes('Georgia'))
    assert.equal(serif.titleFont, serif.monoFont)

    const local = resolveCardFonts('Fira "Code";\n')
    assert.ok(local.titleFont.startsWith('"Fira Code",'))
    assert.equal(local.titleFont, local.monoFont)
  })
})
