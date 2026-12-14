/**
 * The vault engine's page (CR-057). It is never shown, runs in Chromium's sandbox with every
 * network request refused, and holds the unlocked databases. Its preload hands it one message
 * port per window; each port carries requests in and replies out, nothing else.
 */
import { initCrypto } from '../kdbx/database'
import { workerRegexTest } from '../kdbx/regexRunner'
import type { EngineRole } from '@shared/engine'
import { Vault } from './vault'

// Window titles meet window associations' regular expressions in a worker, with a time limit.
const vault = new Vault(null, workerRegexTest)
initCrypto()

/** `client`: the window the port is for (CR-059); it may ask only for its own databases. */
function serve(port: MessagePort, role: EngineRole, client: string | null): void {
  port.onmessage = (e: MessageEvent<unknown>) => {
    void vault.handle(e.data, role, client).then((reply) => {
      if (reply) port.postMessage(reply)
    })
  }
  port.start()
}

// Only the preload talks to this page, through the page's own window.
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || !e.data || typeof e.data !== 'object') return
  const { kind, role, client } = e.data as { kind?: unknown; role?: unknown; client?: unknown }
  const key = typeof client === 'string' && client ? client : null
  // The main process's own port: it may ask for the secrets it hands on itself (clipboard, auto-type, agent, Touch ID).
  if (kind === 'engine:port' && e.ports.length === 1) {
    if (role === 'main') serve(e.ports[0], 'main', null)
    else if (key) serve(e.ports[0], 'window', key)
  }
  // A window's page reloaded or closed: its databases close with it, as before the engine.
  else if (kind === 'engine:reset') {
    if (key) vault.lockClient(key)
    else vault.lockAll()
  }
})
window.postMessage({ kind: 'engine:ready' }, '*')
