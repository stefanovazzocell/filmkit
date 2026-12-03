/**
 * Shared DOM helpers, toast notifications, and serialized modal dialog controller.
 */

export interface DialogButton {
  label: string
  primary?: boolean
  danger?: boolean
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

export function downloadBlob(blob: Blob, filename: string, revokeMs = 1000): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), revokeMs)
}

export function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  downloadBlob(blob, filename)
}

/** Returns true when keyboard event originated inside an editable text control. */
export function isEditableTarget(target: EventTarget | null, allowRange = false): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true
  if (target.tagName === 'INPUT') {
    return allowRange ? (target as HTMLInputElement).type !== 'range' : true
  }
  return target.isContentEditable
}

/** Wire backdrop click, close button, and Escape key (respecting stacked dialogs) to close a modal overlay. */
export function wireModalDismiss(
  overlay: HTMLElement,
  closeBtn: HTMLElement,
  dialogOverlay: HTMLElement,
  onClose: () => void,
): void {
  closeBtn.addEventListener('click', onClose)
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) onClose()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('visible') && !dialogOverlay.classList.contains('visible')) {
      onClose()
    }
  })
}

export function createToastController(toastEl: HTMLElement): (msg: string, durationMs?: number) => void {
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  return (msg: string, durationMs = 2000) => {
    toastEl.textContent = msg
    toastEl.classList.add('visible')
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('visible')
      toastTimer = null
    }, durationMs)
  }
}

export interface DialogController {
  showDialog(title: string, message: string | Node, buttons: DialogButton[]): Promise<number>
  promptTextDialog(title: string, label: string, initialValue?: string): Promise<string | null>
}

export function createDialogController(
  dialogOverlay: HTMLElement,
  dialogTitle: HTMLElement,
  dialogMessage: HTMLElement,
  dialogActions: HTMLElement,
): DialogController {
  let dialogQueue: Promise<unknown> = Promise.resolve()

  function showDialog(title: string, message: string | Node, buttons: DialogButton[]): Promise<number> {
    const next = dialogQueue.then(() => new Promise<number>((resolve) => {
      dialogTitle.textContent = title
      if (message instanceof Node) {
        dialogMessage.replaceChildren(message)
      } else {
        dialogMessage.textContent = message
      }
      dialogActions.replaceChildren()

      let settled = false
      const finish = (index: number) => {
        if (settled) return
        settled = true
        document.removeEventListener('keydown', onKey)
        dialogOverlay.classList.remove('visible')
        resolve(index)
      }
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && dialogOverlay.classList.contains('visible')) {
          e.preventDefault()
          finish(0)
        }
      }

      buttons.forEach((btn, i) => {
        const btnEl = document.createElement('button')
        btnEl.textContent = btn.label
        if (btn.primary) btnEl.classList.add('primary')
        if (btn.danger) btnEl.classList.add('danger')
        btnEl.addEventListener('click', () => finish(i))
        dialogActions.appendChild(btnEl)
      })
      document.addEventListener('keydown', onKey)
      dialogOverlay.classList.add('visible')
    }))
    dialogQueue = next.catch(() => {})
    return next
  }

  async function promptTextDialog(title: string, label: string, initialValue = ''): Promise<string | null> {
    const wrap = el('div', undefined, 'settings-grid')
    const ctrl = el('div', undefined, 'control')
    ctrl.appendChild(el('label', label))
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'paste-name-input'
    input.value = initialValue
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        const primary = dialogActions.querySelector<HTMLButtonElement>('button.primary')
        primary?.click()
      }
    })
    ctrl.appendChild(input)
    wrap.appendChild(ctrl)
    setTimeout(() => { input.focus(); input.select() }, 30)
    const choice = await showDialog(title, wrap, [{ label: 'Cancel' }, { label: 'Save', primary: true }])
    if (choice !== 1) return null
    const trimmed = input.value.trim()
    return trimmed || null
  }

  return { showDialog, promptTextDialog }
}
