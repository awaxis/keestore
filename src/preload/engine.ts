/**
 * Preload of the vault engine's page (CR-057). It passes the message ports the main process gives
 * it to the page, once the page listens. The page gets no other access: no Node, no IPC.
 */
import { ipcRenderer } from 'electron'

/** The page's window, as far as this preload uses it (this project is typed without the DOM). */
interface PageWindow {
  postMessage(message: unknown, targetOrigin: string, transfer?: MessagePort[]): void
  addEventListener(type: 'message', listener: (e: { source: unknown; data: unknown }) => void): void
}
const page = globalThis as unknown as PageWindow

let ready = false
const waiting: { data: { kind: string; role?: string }; ports: MessagePort[] }[] = []

function deliver(data: { kind: string; role?: string }, ports: MessagePort[] = []): void {
  if (!ready) waiting.push({ data, ports })
  // The page has no other frame: '*' is this window only.
  else page.postMessage(data, '*', ports)
}

page.addEventListener('message', (e) => {
  if (e.source !== page || (e.data as { kind?: unknown } | null)?.kind !== 'engine:ready' || ready) return
  ready = true
  for (const w of waiting.splice(0)) deliver(w.data, w.ports)
})

// `role`: 'main' for the main process's own port, else a window's.
ipcRenderer.on('engine:port', (e, role: unknown) => {
  if (e.ports.length === 1) deliver({ kind: 'engine:port', role: role === 'main' ? 'main' : 'window' }, [e.ports[0]])
})
ipcRenderer.on('engine:reset', () => deliver({ kind: 'engine:reset' }))
