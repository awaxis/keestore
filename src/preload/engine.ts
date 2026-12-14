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

type Delivery = { kind: string; role?: string; client?: string }

let ready = false
const waiting: { data: Delivery; ports: MessagePort[] }[] = []

function deliver(data: Delivery, ports: MessagePort[] = []): void {
  if (!ready) waiting.push({ data, ports })
  // The page has no other frame: '*' is this window only.
  else page.postMessage(data, '*', ports)
}

page.addEventListener('message', (e) => {
  if (e.source !== page || (e.data as { kind?: unknown } | null)?.kind !== 'engine:ready' || ready) return
  ready = true
  for (const w of waiting.splice(0)) deliver(w.data, w.ports)
})

const key = (v: unknown): string | undefined => (typeof v === 'string' && /^w\d{1,9}$/.test(v) ? v : undefined)

// 'main' for the main process's own port, else the window's key (CR-059): a window asks only for its own databases.
ipcRenderer.on('engine:port', (e, owner: unknown) => {
  if (e.ports.length !== 1) return
  if (owner === 'main') deliver({ kind: 'engine:port', role: 'main' }, [e.ports[0]])
  else if (key(owner)) deliver({ kind: 'engine:port', role: 'window', client: key(owner) }, [e.ports[0]])
})
// A window's page reloaded or closed: its databases lock. Without a key, all of them.
ipcRenderer.on('engine:reset', (_e, owner: unknown) => deliver({ kind: 'engine:reset', client: key(owner) }))
