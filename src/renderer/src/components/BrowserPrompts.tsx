import { t } from '@shared/i18n'
import type { ReactNode } from 'react'
import { useStore, type BrowserPrompt } from '../store'
import { Generator } from './Modals'

const promptKeys = new WeakMap<BrowserPrompt, number>()
let nextPromptKey = 1
const keyOf = (p: BrowserPrompt): number => {
  if (!promptKeys.has(p)) promptKeys.set(p, nextPromptKey++)
  return promptKeys.get(p)!
}

/**
 * A password to generate for the browser extension, above everything else. The extension's other questions have
 * their own window at the mouse pointer (CR-069).
 */
export function BrowserPrompts(): ReactNode {
  const prompt = useStore((s) => s.browserPrompts[0])
  if (!prompt || prompt.type !== 'generate') return null
  // Keyed by the prompt, so a new question never inherits the previous one's state.
  return (
    <div className="browser-prompt" key={keyOf(prompt)}>
      <Generator title={t('gen.browserTitle')} onUse={(pw) => prompt.resolve(pw)} onClose={() => prompt.resolve(null)} />
    </div>
  )
}
