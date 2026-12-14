/**
 * Shows the questions the KeePassXC-Browser extension's requests ask, and does what their answers say: saving,
 * locking. The main process passes the requests to the vault (CR-057 part 4): this page never sees a request,
 * a login or a password, except one it generated itself.
 */
import type { BrowserQuestion } from '@shared/engine'
import { forgetGenerated, rememberGenerated } from './recentPasswords'
import { askBrowser, browserChanged, lockDocNow, type BrowserPrompt } from './store'

const api = window.keestore

async function answer(id: number, question: BrowserQuestion): Promise<unknown> {
  const reply = await askBrowser<unknown>((resolve) => ({ ...question, resolve }) as BrowserPrompt)
  // Kept until the extension saves a login with it (CR-050), under the name the main process knows it by.
  if (question.type === 'generate' && typeof reply === 'string' && reply) rememberGenerated(reply, Date.now(), `browser-${id}`)
  return reply
}

/** Starts answering browser questions. Returns the function that stops it. */
export function startBrowserBridge(): () => void {
  const stops = [
    api.onBrowserQuestion(({ id, question }) => {
      answer(id, question)
        .catch((err: unknown) => {
          console.error('Browser question failed:', err)
          return null
        })
        .then((reply) => api.answerBrowser(id, reply))
    }),
    api.onBrowserChanged((docs) => docs.forEach(browserChanged)),
    api.onBrowserSaved((ids) => ids.forEach(forgetGenerated)),
    // Saves pending changes first, like the idle lock.
    api.onBrowserLock((doc) => void lockDocNow(doc))
  ]
  return () => stops.forEach((stop) => stop())
}
