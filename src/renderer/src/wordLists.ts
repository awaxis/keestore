/** The words a passphrase preset draws from (CR-094), read when first needed and then kept. */
import { defaultPassphrase, type GeneratorPreset } from '@shared/api'
import { BUILT_IN_WORDS } from '@shared/wordLists'
import { generate, type Generated } from './kdbx/generator'

let builtIn: Promise<string[]> | undefined
const added = new Map<string, string[]>()

const builtInWords = (): Promise<string[]> => (builtIn ??= import('./assets/eff-large.txt?raw').then((m) => m.default.trim().split('\n')))

/** `missing`: the preset's list isn't on this computer, so the built-in one is used. */
export async function generateFor(p: GeneratorPreset): Promise<Generated & { missing: boolean }> {
  if (p.mode !== 'passphrase') return { ...generate(p, []), missing: false }
  const id = (p.passphrase ?? defaultPassphrase).list
  let words = id === BUILT_IN_WORDS ? await builtInWords() : added.get(id)
  if (!words) {
    words = (await window.keestore.wordListWords(id).catch(() => null)) ?? undefined
    if (words) added.set(id, words)
  }
  return { ...generate(p, words ?? (await builtInWords())), missing: !words }
}

export const forgetWordList = (id: string): void => void added.delete(id)
