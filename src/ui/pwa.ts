/**
 * PWA Service Worker registration and non-intrusive update banner.
 */

import type { DialogButton } from './dom.ts'

export interface PwaUpdaterDeps {
  bannerEl: HTMLElement
  reloadBtn: HTMLButtonElement
  dismissBtn: HTMLButtonElement
  hasUnsavedChanges: () => boolean
  showDialog: (title: string, message: string | Node, buttons: DialogButton[]) => Promise<number>
  log: (msg: string) => void
}

export function initPwaUpdater(deps: PwaUpdaterDeps): void {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return

  let waitingWorker: ServiceWorker | null = null
  let userTriggeredReload = false
  let reloading = false

  const showUpdateBanner = (worker: ServiceWorker) => {
    waitingWorker = worker
    deps.bannerEl.hidden = false
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!userTriggeredReload || reloading) return
    reloading = true
    window.location.reload()
  })

  deps.dismissBtn.addEventListener('click', () => {
    deps.bannerEl.hidden = true
  })

  deps.reloadBtn.addEventListener('click', async () => {
    if (!waitingWorker) return
    if (deps.hasUnsavedChanges()) {
      const choice = await deps.showDialog(
        'Unsaved Camera Changes',
        'You have unsaved changes to camera presets. Reload anyway to apply the update?',
        [{ label: 'Later' }, { label: 'Reload Now', primary: true }],
      )
      if (choice !== 1) return
    }
    userTriggeredReload = true
    deps.bannerEl.hidden = true
    waitingWorker.postMessage({ type: 'SKIP_WAITING' })
  })

  const registerSw = () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      deps.log('Service Worker registered (offline ready)')
      if (reg.waiting) showUpdateBanner(reg.waiting)
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(installing)
          }
        })
      })
    }).catch((err) => {
      deps.log(`Service Worker registration skipped: ${err}`)
    })
  }

  if (document.readyState === 'complete') registerSw()
  else window.addEventListener('load', registerSw, { once: true })
}
