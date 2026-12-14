/**
 * The vault engine's page (CR-057). It is never shown, runs in Chromium's sandbox with every
 * network request refused, and holds the unlocked databases. Its preload hands it one message
 * port per window; each port carries requests in and replies out, nothing else.
 */
import { initCrypto } from '../kdbx/database'
import { workerRegexTest } from '../kdbx/regexRunner'
import { Vault } from './vault'

// Window titles meet window associations' regular expressions in a worker, with a time limit.
const vault = new Vault(null, workerRegexTest)
initCrypto()

function serve(port: MessagePort): void {
  port.onmessage = (e: MessageEvent<unknown>) => {
    void vault.handle(e.data).then((reply) => {
      if (reply) port.postMessage(reply)
    })
  }
  port.start()
}

// Only the preload talks to this page, through the page's own window.
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || !e.data || typeof e.data !== 'object') return
  const kind = (e.data as { kind?: unknown }).kind
  if (kind === 'engine:port' && e.ports.length === 1) serve(e.ports[0])
  // The window's page reloaded or closed: its databases close with it, as before the engine.
  else if (kind === 'engine:reset') vault.lockAll()
})
window.postMessage({ kind: 'engine:ready' }, '*')
