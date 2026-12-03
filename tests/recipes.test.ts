import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { RECIPE_CATALOG } from '../src/recipes/catalog.ts'
import {
  FilmSimLabels,
  MONOCHROME_TONE_SIMS,
  NO_COLOR_SIMS,
  WBMode,
  WBModeLabels,
  WB_KELVIN_PRESETS,
} from '../src/profile/enums.ts'
import { sanitizePresetValues, translateUIToPresetProps } from '../src/profile/preset-translate.ts'

describe('curated recipe catalog', () => {
  it('has >= 20 recipes with unique valid IDs, names, film sims, WB modes, and exact Kelvin presets', () => {
    assert.ok(RECIPE_CATALOG.length >= 20)
    const ids = new Set<string>()
    const validKelvins = new Set<number>(WB_KELVIN_PRESETS)

    for (const recipe of RECIPE_CATALOG) {
      assert.match(recipe.id, /^[a-z0-9-]+$/, `invalid recipe id format: ${recipe.id}`)
      assert.ok(!ids.has(recipe.id), `duplicate recipe id: ${recipe.id}`)
      ids.add(recipe.id)

      assert.ok(recipe.name.trim().length > 0 && recipe.name.length <= 64, `invalid name: ${recipe.id}`)
      assert.ok(recipe.author.trim().length > 0, `missing author: ${recipe.id}`)
      assert.ok(recipe.tags.length > 0, `missing tags: ${recipe.id}`)

      assert.ok(
        recipe.values.filmSimulation in FilmSimLabels,
        `unknown filmSimulation ${recipe.values.filmSimulation} in ${recipe.id}`,
      )
      assert.ok(
        recipe.values.whiteBalance in WBModeLabels,
        `unknown whiteBalance ${recipe.values.whiteBalance} in ${recipe.id}`,
      )
      assert.ok(
        validKelvins.has(recipe.values.wbColorTemp),
        `non-preset wbColorTemp ${recipe.values.wbColorTemp} in ${recipe.id}`,
      )

      // Canonical values should survive sanitizePresetValues unchanged
      assert.deepEqual(
        sanitizePresetValues(recipe.values),
        recipe.values,
        `recipe values not canonical: ${recipe.id}`,
      )
    }
  })

  it('translates every curated recipe cleanly to camera preset properties', () => {
    for (const recipe of RECIPE_CATALOG) {
      const props = translateUIToPresetProps(recipe.values)
      assert.ok(props.length >= 15, `unexpected prop count for ${recipe.id}`)

      const isMono = NO_COLOR_SIMS.has(recipe.values.filmSimulation)
      const hasColorProp = props.some(p => p.id === 0xD19F)
      assert.equal(hasColorProp, !isMono, `Color prop mismatch for ${recipe.id}`)

      const wbIdx = props.findIndex(p => p.id === 0xD199)
      assert.ok(wbIdx >= 0, `missing WB prop for ${recipe.id}`)
      if (recipe.values.whiteBalance === WBMode.ColorTemp) {
        assert.equal(props[wbIdx + 1]?.id, 0xD19C, `D19C must immediately follow D199 for ${recipe.id}`)
      } else {
        assert.equal(props.some(p => p.id === 0xD19C), false, `unexpected D19C for ${recipe.id}`)
      }

      const isMonoTone = MONOCHROME_TONE_SIMS.has(recipe.values.filmSimulation)
      if (isMonoTone) {
        assert.equal(props.some(p => p.id === 0xD193), true)
        assert.equal(props.some(p => p.id === 0xD194), true)
      } else {
        assert.equal(props.some(p => p.id === 0xD193), false)
        assert.equal(props.some(p => p.id === 0xD194), false)
      }
    }
  })
})
