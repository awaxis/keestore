/**
 * Passes requests from the KeePassXC-Browser extension to the vault (CR-057), shows the questions it asks,
 * and does what it says once it has answered: saving, remembering, locking.
 */
import type { BrowserReply, BrowserRequest } from '@shared/api'
import type { BrowserStep } from '@shared/engine'
import { rememberGenerated, savedPassword } from './recentPasswords'
import { askBrowser, browserChanged, fileName, fromVault, lockDocNow, openDocs, rememberDecisions, useStore, type BrowserPrompt } from './store'

const ACTION_CANCELLED_OR_DENIED = 6
const DATABASE_NOT_OPENED = 1

async function handle(request: BrowserRequest): Promise<BrowserReply> {
  const docs = openDocs().map((d) => ({ doc: d.id, name: fileName(d.filePath), readOnly: d.readOnly }))
  if (!docs.length) return { error: DATABASE_NOT_OPENED }
  const decisions = useStore.getState().settings.browserDecisions ?? {}
  let step = await fromVault<BrowserStep>({ action: 'browser', request, docs, decisions })
  while ('ask' in step) {
    const { token, ask } = step
    const answer = await askBrowser<unknown>((resolve) => ({ ...ask, resolve }) as BrowserPrompt)
    step = await fromVault<BrowserStep>({ action: 'browserAnswer', token, answer })
  }
  const { reply, effects } = step
  if (effects.saved !== null) savedPassword(effects.saved)
  // Kept until the extension saves a login with it (CR-050).
  if (effects.generated !== null) rememberGenerated(effects.generated)
  // Remembered on this computer: the database isn't changed.
  if (effects.decided) await rememberDecisions(effects.decided)
  for (const id of effects.changed) browserChanged(id)
  // Saves pending changes first, like the idle lock. Lock after replying.
  const lock = effects.lock
  if (lock !== null) setTimeout(() => void lockDocNow(lock), 0)
  return reply
}

/** Starts answering browser requests. Returns the function that stops it. */
export function startBrowserBridge(): () => void {
  return window.keestore.onBrowserRequest((request) => {
    handle(request)
      .catch((err: unknown) => {
        console.error('Browser request failed:', err)
        return { error: ACTION_CANCELLED_OR_DENIED }
      })
      .then((reply) => window.keestore.replyToBrowser(request.id, reply))
  })
}
