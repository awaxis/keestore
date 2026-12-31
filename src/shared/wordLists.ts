/**
 * Word lists for passphrases (CR-094). EFF's comes with KeeStore; others are added from a text file, and stay on this
 * computer: a preset names one by an ID made from its words, so the same file added elsewhere is the same list there.
 */
export interface WordListInfo {
  id: string
  /** The file's name, without its extension. */
  name: string
  count: number
}

/** EFF's large list. */
export const BUILT_IN_WORDS = 'eff-large'

export const WORD_LIST_LIMITS = {
  file: 4 * 1024 * 1024,
  /** Fewer make a weak passphrase. */
  min: 1000,
  max: 200_000,
  word: 40,
  name: 60,
  lists: 30
} as const

export const isWordListId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)

/**
 * The words of a text file: one a line, alone or after its Diceware number (`11111 abacus`). Blank lines, comments and
 * the lines of a PGP signature are left out, and a word that is there twice, in any case, counts once.
 */
export function parseWordList(text: string): string[] {
  const words = new Map<string, string>()
  const body = text.replace(/^\uFEFF/, '').replace(/-----BEGIN PGP SIGNATURE-----[\s\S]*/, '')
  for (const line of body.split(/\r\n|\r|\n/)) {
    if (/^\s*(#|\/\/|-----|Hash:)/.test(line)) continue
    const word = line.trim().replace(/^[1-9][0-9]{0,9}[.:]?\s+/, '').normalize('NFC')
    if (!word || word.length > WORD_LIST_LIMITS.word || /[\s\p{C}]/u.test(word)) continue
    const key = word.toLowerCase()
    if (!words.has(key)) words.set(key, word)
  }
  return [...words.values()]
}
