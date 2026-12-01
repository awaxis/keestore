import { copyValue } from './store'

/** The selected text, if any of it is a secret on screen (marked data-secret). */
function selectedSecret(): { text: string; field: boolean } | null {
  const el = document.activeElement
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const text = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
    // A hidden password field refuses copies by itself.
    return el.hasAttribute('data-secret') && el.type !== 'password' && text ? { text, field: true } : null
  }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const secret = [...document.querySelectorAll('[data-secret]')].some((e) => !(e instanceof HTMLInputElement) && range.intersectsNode(e))
  return secret ? { text: selection.toString(), field: false } : null
}

/** Copying selected text with the keyboard or the menu protects secrets like the copy buttons do. */
export function copySelectedSecrets(): void {
  const handle = (e: ClipboardEvent): void => {
    const secret = selectedSecret()
    // An ordinary copy: the clipboard changes after this event.
    if (!secret) return void setTimeout(() => window.keestore.checkClipboard(), 100)
    e.preventDefault()
    if (e.type === 'cut' && secret.field) document.execCommand('delete')
    void copyValue(secret.text, true)
  }
  document.addEventListener('copy', handle)
  document.addEventListener('cut', handle)
}
