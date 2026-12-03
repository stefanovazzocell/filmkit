/**
 * Pre-Write Camera Preset Diff dialog builder.
 */

import {
  ColorChromeFxBlueLabels,
  ColorChromeLabels,
  DRangePriorityLabels,
  DynRangeLabels,
  FilmSimLabels,
  GrainSizeLabels,
  GrainStrengthLabels,
  SmoothSkinLabels,
  WBModeLabels,
} from '../profile/enums.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import type { PresetStore, WorkingPreset } from '../preset-store.ts'
import { el } from './dom.ts'

export function grainLabel(combined: number): string {
  const s = combined & 0xFF
  if (s === 0) return 'Off'
  const sz = (combined >> 8) & 0xFF
  return `${GrainStrengthLabels[s] ?? s} ${GrainSizeLabels[sz] ?? sz}`
}

const DIFF_FIELDS: Array<{ key: keyof PresetUIValues; label: string; fmt?: (v: number) => string }> = [
  { key: 'filmSimulation', label: 'Film Sim', fmt: v => FilmSimLabels[v] ?? String(v) },
  { key: 'dynamicRange', label: 'DR', fmt: v => DynRangeLabels[v] ?? 'Auto' },
  { key: 'dRangePriority', label: 'DR-P', fmt: v => DRangePriorityLabels[v] ?? String(v) },
  { key: 'grainEffect', label: 'Grain', fmt: v => grainLabel(v) },
  { key: 'colorChrome', label: 'Color Chrome', fmt: v => ColorChromeLabels[v] ?? String(v) },
  { key: 'colorChromeFxBlue', label: 'FX Blue', fmt: v => ColorChromeFxBlueLabels[v] ?? String(v) },
  { key: 'smoothSkin', label: 'Smooth Skin', fmt: v => SmoothSkinLabels[v] ?? String(v) },
  { key: 'whiteBalance', label: 'WB', fmt: v => WBModeLabels[v] ?? String(v) },
  { key: 'wbColorTemp', label: 'Kelvin', fmt: v => `${v}K` },
  { key: 'wbShiftR', label: 'WB R', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'wbShiftB', label: 'WB B', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'highlightTone', label: 'Highlights', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'shadowTone', label: 'Shadows', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'color', label: 'Color', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'monoWC', label: 'Mono WC', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'monoMG', label: 'Mono MG', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'sharpness', label: 'Sharpness', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'noiseReduction', label: 'NR', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'clarity', label: 'Clarity', fmt: v => (v > 0 ? `+${v}` : String(v)) },
  { key: 'exposure', label: 'Exposure', fmt: v => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)) },
]

export function buildPreWriteDiffNode(
  store: PresetStore,
  workingCopies: Map<string, WorkingPreset>,
  dirtySlots: number[],
): Node {
  const frag = document.createDocumentFragment()
  const slotNames = dirtySlots.map(i => `C${i + 1}`).join(', ')
  frag.append(el('div', `Write changes to ${slotNames}? This will overwrite the current recipes on the camera.`))
  const list = el('div', undefined, 'preset-diff-list')

  for (const slotIdx of dirtySlots) {
    const presetId = store.slotMap[slotIdx]
    if (!presetId) continue
    const wc = workingCopies.get(presetId)
    const preset = store.presets.get(presetId)
    const nextName = wc?.name ?? preset?.name ?? `C${slotIdx + 1}`
    const nextValues = wc?.values ?? preset?.values
    if (!nextValues) continue

    const origId = store.originalSlotMap[slotIdx]
    const origSnap = origId ? store.cameraSnapshots.get(origId) ?? null : null

    const card = el('div', undefined, 'preset-diff-slot')
    const header = el('div', undefined, 'preset-diff-header')
    if (origSnap && origSnap.name !== nextName) {
      header.append(`C${slotIdx + 1} \u00b7 ${origSnap.name}`, el('span', ' \u2192 ', 'preset-diff-arrow'), nextName)
    } else {
      header.textContent = `C${slotIdx + 1} \u00b7 ${nextName}`
    }
    card.appendChild(header)

    const changesEl = el('div', undefined, 'preset-diff-changes')
    const diffs: string[] = []
    if (origSnap) {
      for (const f of DIFF_FIELDS) {
        const oldVal = origSnap.values[f.key]
        const newVal = nextValues[f.key]
        if (oldVal !== newVal) {
          const fmt = f.fmt ?? ((v: number) => String(v))
          diffs.push(`${f.label}: ${fmt(oldVal)} \u2192 ${fmt(newVal)}`)
        }
      }
    }
    changesEl.textContent = diffs.length > 0 ? diffs.join(', ') : (origSnap ? 'Slot reassigned / renamed' : 'New recipe')
    card.appendChild(changesEl)
    list.appendChild(card)
  }

  frag.appendChild(list)
  return frag
}
