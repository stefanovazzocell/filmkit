/**
 * Recipe Library modal controller (Curated 20-recipe catalog + persistent Custom Library CRUD).
 */

import {
  addLocalPreset,
  hasLocalDuplicate,
  type PresetStore,
  type WorkingPreset,
} from '../preset-store.ts'
import { buildRecipeShareHash } from '../preset-url.ts'
import { FilmSimLabels } from '../profile/enums.ts'
import type { PresetUIValues } from '../profile/preset-translate.ts'
import { RECIPE_CATALOG, type CuratedRecipe, type RecipeTag } from '../recipes/catalog.ts'
import {
  addCustomRecipe,
  deleteCustomRecipe,
  loadCustomLibrary,
  renameCustomRecipe,
  saveCustomLibrary,
  updateCustomRecipeValues,
  type CustomRecipe,
} from '../recipes/custom-library.ts'
import { el, wireModalDismiss, type DialogButton } from './dom.ts'

export interface RecipeLibraryDeps {
  overlay: HTMLElement
  closeBtn: HTMLButtonElement
  dialogOverlay: HTMLElement
  saveToLibraryBtn: HTMLButtonElement
  clearCustomBtn: HTMLButtonElement
  searchInput: HTMLInputElement
  simFilter: HTMLSelectElement
  chipsEl: HTMLElement
  gridEl: HTMLElement
  getStore: () => PresetStore
  getWorkingCopies: () => Map<string, WorkingPreset>
  getCurrentUIValues: () => PresetUIValues
  getDefaultRecipeName: () => string
  canSaveCurrent: () => boolean
  tryRecipe: (name: string, values: PresetUIValues, isCustom: boolean) => void
  selectPreset: (id: string, preserveWorkingCopy?: boolean) => void
  flushSaveLocal: () => void
  renderPresetList: () => void
  updatePresetBar: () => void
  showDialog: (title: string, message: string | Node, buttons: DialogButton[]) => Promise<number>
  promptTextDialog: (title: string, label: string, initialValue?: string) => Promise<string | null>
  showToast: (msg: string) => void
  log: (msg: string) => void
}

export interface RecipeLibraryController {
  open: () => void
  close: () => void
  renderGrid: () => void
  addFromUrl: (name: string, values: PresetUIValues) => { recipe: CustomRecipe; duplicate: boolean }
  copyRecipeUrlToClipboard: (name: string, values: Readonly<PresetUIValues>, notifyDialog?: boolean) => void
}

export function initRecipeLibraryModal(deps: RecipeLibraryDeps): RecipeLibraryController {
  let activeRecipeTag: 'all' | 'custom' | RecipeTag = 'all'
  let customLibrary: CustomRecipe[] = loadCustomLibrary()

  for (const [val, label] of Object.entries(FilmSimLabels)) {
    const opt = document.createElement('option')
    opt.value = val
    opt.textContent = label
    deps.simFilter.appendChild(opt)
  }

  function open() {
    deps.saveToLibraryBtn.disabled = !deps.canSaveCurrent()
    renderGrid()
    deps.overlay.classList.add('visible')
    deps.searchInput.focus()
  }

  function close() {
    closeCardMenu?.()
    deps.overlay.classList.remove('visible')
  }

  wireModalDismiss(deps.overlay, deps.closeBtn, deps.dialogOverlay, close)

  function copyRecipeUrlToClipboard(name: string, values: Readonly<PresetUIValues>, notifyDialog = false) {
    const url = `${location.origin}${location.pathname}${buildRecipeShareHash(name, values)}`
    navigator.clipboard.writeText(url).then(() => {
      deps.log(`Link copied for "${name}"`)
      if (notifyDialog) {
        deps.showDialog('Link Copied', `Shareable link for "${name}" copied to clipboard.`, [{ label: 'OK', primary: true }])
      } else {
        deps.showToast(`Link copied for "${name}"`)
      }
    }).catch(() => {
      deps.log('Failed to copy link to clipboard')
    })
  }

  function sendRecipeToSlot(recipe: { name: string; values: Readonly<PresetUIValues> }, slotIndex: number) {
    const store = deps.getStore()
    const slotId = store.slotMap[slotIndex]
    if (!slotId) return
    deps.getWorkingCopies().set(slotId, { name: recipe.name, values: { ...recipe.values } })
    deps.selectPreset(slotId, true)
    deps.renderPresetList()
    deps.updatePresetBar()
    deps.showToast(`Staged "${recipe.name}" in C${slotIndex + 1}`)
    deps.log(`Staged "${recipe.name}" in C${slotIndex + 1} (click Save to Camera to write)`)
  }

  function appendSlotSelect(actions: HTMLElement, recipe: { name: string; values: Readonly<PresetUIValues> }) {
    const store = deps.getStore()
    if (store.slotCount <= 0) return
    const slotSel = el('select', undefined, 'recipe-slot-select')
    const placeholder = el('option', 'Slot\u2026')
    placeholder.value = ''
    slotSel.appendChild(placeholder)
    for (let i = 0; i < store.slotCount; i++) {
      const opt = el('option', `C${i + 1}`)
      opt.value = String(i)
      slotSel.appendChild(opt)
    }
    slotSel.addEventListener('change', () => {
      if (!slotSel.value) return
      sendRecipeToSlot(recipe, parseInt(slotSel.value))
      slotSel.value = ''
      close()
    })
    actions.appendChild(slotSel)
  }

  let closeCardMenu: (() => void) | null = null

  function renderCustomRecipeCard(rec: CustomRecipe): HTMLElement {
    const card = el('div', undefined, 'recipe-card')
    const head = el('div', undefined, 'recipe-card-head')
    head.appendChild(el('div', rec.name, 'recipe-card-title'))
    head.appendChild(el('span', 'Saved', 'recipe-badge recipe-badge-custom'))
    card.appendChild(head)

    const simLabel = FilmSimLabels[rec.values.filmSimulation] ?? 'Film Sim'
    card.appendChild(el('div', `${simLabel} · Saved Recipe`, 'recipe-card-meta'))

    const actions = el('div', undefined, 'recipe-card-actions')

    const tryBtn = el('button', 'Try', 'primary')
    tryBtn.addEventListener('click', () => {
      deps.tryRecipe(rec.name, rec.values, true)
      close()
    })
    actions.appendChild(tryBtn)

    const addBtn = el('button', '+ Local')
    addBtn.addEventListener('click', () => {
      const store = deps.getStore()
      if (hasLocalDuplicate(store, rec.name, rec.values, deps.getWorkingCopies())) {
        deps.showToast(`"${rec.name}" is already in Local recipes`)
        return
      }
      const id = addLocalPreset(store, rec.name, rec.values)
      deps.flushSaveLocal()
      deps.selectPreset(id)
      close()
      deps.showToast(`Added "${rec.name}" to Local recipes`)
      deps.log(`Added "${rec.name}" to Local recipes`)
    })
    actions.appendChild(addBtn)

    appendSlotSelect(actions, rec)

    const moreWrap = el('div', undefined, 'recipe-card-more-wrap')
    const moreBtn = el('button', '\u22ef', 'recipe-card-more-btn')
    moreBtn.type = 'button'
    moreBtn.title = 'More actions'
    moreBtn.setAttribute('aria-label', 'More actions')
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const existing = moreWrap.querySelector('.recipe-card-more-menu')
      if (closeCardMenu) {
        const prevClose = closeCardMenu
        prevClose()
        if (existing) return
      }

      const menu = el('div', undefined, 'recipe-card-more-menu')
      const dismiss = () => {
        menu.remove()
        document.removeEventListener('click', onOutside)
        if (closeCardMenu === dismiss) closeCardMenu = null
      }
      const onOutside = (ev: MouseEvent) => {
        if (!moreWrap.contains(ev.target as Node)) dismiss()
      }

      const addItem = (label: string, onClick: () => void, danger = false) => {
        const item = el('button', label, danger ? 'danger-menu-item' : undefined)
        item.type = 'button'
        item.addEventListener('click', (ev) => {
          ev.stopPropagation()
          dismiss()
          onClick()
        })
        menu.appendChild(item)
      }

      addItem('Share Link', () => copyRecipeUrlToClipboard(rec.name, rec.values, false))
      addItem('Rename', async () => {
        const next = await deps.promptTextDialog('Rename Recipe', 'New name', rec.name)
        if (!next || next === rec.name) return
        customLibrary = renameCustomRecipe(customLibrary, rec.id, next)
        saveCustomLibrary(customLibrary)
        renderGrid()
        deps.showToast(`Renamed to "${next}"`)
      })
      addItem('Update from Current', async () => {
        const choice = await deps.showDialog(
          'Update Saved Recipe',
          `Update "${rec.name}" with the current adjustments?`,
          [{ label: 'Cancel' }, { label: 'Update', primary: true }],
        )
        if (choice !== 1) return
        customLibrary = updateCustomRecipeValues(customLibrary, rec.id, deps.getCurrentUIValues())
        saveCustomLibrary(customLibrary)
        renderGrid()
        deps.showToast(`Updated "${rec.name}"`)
      })
      addItem('Delete', async () => {
        const choice = await deps.showDialog(
          'Delete Saved Recipe',
          `Delete "${rec.name}" from your Saved Recipes?`,
          [{ label: 'Cancel' }, { label: 'Delete', danger: true }],
        )
        if (choice !== 1) return
        customLibrary = deleteCustomRecipe(customLibrary, rec.id)
        saveCustomLibrary(customLibrary)
        renderGrid()
        deps.showToast(`Deleted "${rec.name}"`)
      }, true)

      moreWrap.appendChild(menu)
      closeCardMenu = dismiss
      setTimeout(() => {
        if (closeCardMenu === dismiss) document.addEventListener('click', onOutside)
      }, 0)
    })
    moreWrap.appendChild(moreBtn)
    actions.appendChild(moreWrap)

    card.appendChild(actions)
    return card
  }

  function renderGrid() {
    deps.gridEl.replaceChildren()
    const q = deps.searchInput.value.trim().toLowerCase()
    const simVal = deps.simFilter.value ? parseInt(deps.simFilter.value) : null

    const filteredCustom = (activeRecipeTag === 'all' || activeRecipeTag === 'custom')
      ? customLibrary.filter((rec) => {
          if (simVal !== null && rec.values.filmSimulation !== simVal) return false
          if (q) {
            const simName = (FilmSimLabels[rec.values.filmSimulation] ?? '').toLowerCase()
            if (!`${rec.name} ${simName} custom`.toLowerCase().includes(q)) return false
          }
          return true
        })
      : []

    const filteredCurated: CuratedRecipe[] = activeRecipeTag === 'custom'
      ? []
      : RECIPE_CATALOG.filter((rec) => {
          if (activeRecipeTag !== 'all' && !rec.tags.includes(activeRecipeTag as RecipeTag)) return false
          if (simVal !== null && rec.values.filmSimulation !== simVal) return false
          if (q) {
            const simName = (FilmSimLabels[rec.values.filmSimulation] ?? '').toLowerCase()
            const hay = `${rec.name} ${rec.author} ${simName} ${rec.notes ?? ''} ${rec.sensor}`.toLowerCase()
            if (!hay.includes(q)) return false
          }
          return true
        })

    if (filteredCustom.length === 0 && filteredCurated.length === 0) {
      const emptyMsg = activeRecipeTag === 'custom'
        ? 'No custom recipes yet. Click "Save Current to Library" or open a shared #recipe link.'
        : 'No matching recipes.'
      deps.gridEl.appendChild(el('div', emptyMsg, 'backup-empty'))
      return
    }

    for (const rec of filteredCustom) {
      deps.gridEl.appendChild(renderCustomRecipeCard(rec))
    }

    for (const rec of filteredCurated) {
      const card = el('div', undefined, 'recipe-card')
      const head = el('div', undefined, 'recipe-card-head')
      head.appendChild(el('div', rec.name, 'recipe-card-title'))
      head.appendChild(el('span', rec.sensor, 'recipe-badge'))
      card.appendChild(head)

      const meta = el('div', undefined, 'recipe-card-meta')
      const simLabel = FilmSimLabels[rec.values.filmSimulation] ?? 'Film Sim'
      meta.append(document.createTextNode(`${simLabel} · by `))
      if (rec.sourceUrl) {
        const a = el('a', rec.author)
        a.href = rec.sourceUrl
        a.target = '_blank'
        a.rel = 'noopener'
        meta.appendChild(a)
      } else {
        meta.append(document.createTextNode(rec.author))
      }
      card.appendChild(meta)

      if (rec.notes) {
        card.appendChild(el('div', rec.notes, 'recipe-card-notes'))
      }

      const actions = el('div', undefined, 'recipe-card-actions')

      const tryBtn = el('button', 'Try', 'primary')
      tryBtn.addEventListener('click', () => {
        deps.tryRecipe(rec.name, rec.values, false)
        close()
      })
      actions.appendChild(tryBtn)

      const addBtn = el('button', '+ Local')
      addBtn.addEventListener('click', () => {
        const store = deps.getStore()
        if (hasLocalDuplicate(store, rec.name, rec.values, deps.getWorkingCopies())) {
          deps.showToast(`"${rec.name}" is already in Local recipes`)
          return
        }
        const id = addLocalPreset(store, rec.name, rec.values)
        deps.flushSaveLocal()
        deps.selectPreset(id)
        close()
        deps.showToast(`Added "${rec.name}" to Local recipes`)
        deps.log(`Added "${rec.name}" to Local recipes`)
      })
      actions.appendChild(addBtn)

      appendSlotSelect(actions, rec)

      card.appendChild(actions)
      deps.gridEl.appendChild(card)
    }
  }

  deps.saveToLibraryBtn.addEventListener('click', async () => {
    const defaultName = deps.getDefaultRecipeName() || 'My Recipe'
    const name = await deps.promptTextDialog('Save to Custom Library', 'Recipe name', defaultName)
    if (!name) return
    const res = addCustomRecipe(customLibrary, name, deps.getCurrentUIValues())
    customLibrary = res.items
    saveCustomLibrary(customLibrary)
    renderGrid()
    deps.showToast(res.duplicate ? `"${res.recipe.name}" already in Library` : `Saved "${res.recipe.name}" to Library`)
  })

  deps.clearCustomBtn.addEventListener('click', async () => {
    if (customLibrary.length === 0) {
      deps.showToast('Saved Recipes is already empty')
      return
    }
    const choice = await deps.showDialog(
      'Clear Saved Recipes',
      `Remove all ${customLibrary.length} saved recipe(s) from the Recipe Library? Built-in recipes, Local recipes, and Camera Backups will be preserved.`,
      [{ label: 'Cancel' }, { label: 'Clear', danger: true }],
    )
    if (choice !== 1) return
    customLibrary = []
    saveCustomLibrary(customLibrary)
    renderGrid()
    deps.showToast('Cleared saved recipes')
    deps.log('Cleared Saved Recipes')
  })

  deps.searchInput.addEventListener('input', renderGrid)
  deps.simFilter.addEventListener('change', renderGrid)
  deps.chipsEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.recipe-chip')
    if (!btn) return
    activeRecipeTag = (btn.dataset.tag ?? 'all') as 'all' | 'custom' | RecipeTag
    deps.chipsEl.querySelectorAll('.recipe-chip').forEach(c => c.classList.toggle('active', c === btn))
    renderGrid()
  })

  function addFromUrl(name: string, values: PresetUIValues) {
    const res = addCustomRecipe(customLibrary, name, values)
    customLibrary = res.items
    saveCustomLibrary(customLibrary)
    renderGrid()
    return { recipe: res.recipe, duplicate: res.duplicate }
  }

  return { open, close, renderGrid, addFromUrl, copyRecipeUrlToClipboard }
}
