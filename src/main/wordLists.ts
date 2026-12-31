/** The word lists added on this computer (CR-094): a file each, in KeeStore's own folder, named by a hash of its words. */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { t } from '../shared/i18n'
import { isWordListId, parseWordList, WORD_LIST_LIMITS, type WordListInfo } from '../shared/wordLists'

const FILE = /^[0-9a-f]{32}\.json$/
/** Room for the name and the quotes around each word. */
const MAX_FILE = WORD_LIST_LIMITS.file * 2

const idOf = (words: string[]): string => createHash('sha256').update(words.join('\n')).digest('hex').slice(0, 32)

async function read(folder: string, id: string): Promise<{ name: string; words: string[] } | null> {
  try {
    const path = join(folder, `${id}.json`)
    if ((await stat(path)).size > MAX_FILE) return null
    const { name, words } = JSON.parse(await readFile(path, 'utf8')) as { name: unknown; words: unknown }
    if (typeof name !== 'string' || !Array.isArray(words) || words.length < WORD_LIST_LIMITS.min || words.length > WORD_LIST_LIMITS.max) return null
    // Its name is the hash of its words: one that was changed isn't that list any more.
    return words.every((w) => typeof w === 'string') && idOf(words) === id ? { name: name.slice(0, WORD_LIST_LIMITS.name), words } : null
  } catch {
    return null
  }
}

const installed = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [])).filter((n) => FILE.test(n)).map((n) => n.slice(0, 32))

/** By name. A damaged file is left out. */
export async function listWordLists(folder: string): Promise<WordListInfo[]> {
  const ids = (await installed(folder)).slice(0, WORD_LIST_LIMITS.lists)
  const lists = await Promise.all(ids.map(async (id) => ({ id, list: await read(folder, id) })))
  return lists.flatMap(({ id, list }) => (list ? [{ id, name: list.name, count: list.words.length }] : [])).sort((a, b) => a.name.localeCompare(b.name))
}

/** UTF-8, UTF-16 with its mark, or else the usual encoding of old Windows files. */
function decode(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data)
  }
}

/** Keeps a copy of the file's words: the file itself isn't needed any more. */
export async function addWordList(folder: string, path: string): Promise<WordListInfo> {
  if ((await stat(path)).size > WORD_LIST_LIMITS.file) throw new Error(t('words.tooLarge'))
  const words = parseWordList(decode(await readFile(path)))
  if (words.length < WORD_LIST_LIMITS.min) throw new Error(t('words.tooFew', { n: words.length, min: WORD_LIST_LIMITS.min }))
  if (words.length > WORD_LIST_LIMITS.max) throw new Error(t('words.tooMany', { max: WORD_LIST_LIMITS.max }))
  const id = idOf(words)
  const name = basename(path, extname(path)).slice(0, WORD_LIST_LIMITS.name)
  await mkdir(folder, { recursive: true })
  if ((await installed(folder)).filter((x) => x !== id).length >= WORD_LIST_LIMITS.lists) throw new Error(t('words.tooManyLists', { max: WORD_LIST_LIMITS.lists }))
  const file = join(folder, `${id}.json`)
  const tmp = `${file}.tmp`
  try {
    await writeFile(tmp, JSON.stringify({ name, words }))
    await rename(tmp, file)
  } catch (err) {
    await rm(tmp, { force: true })
    throw err
  }
  return { id, name, count: words.length }
}

/** A list's words, or null when it isn't on this computer. */
export const wordsOf = async (folder: string, id: unknown): Promise<string[] | null> => (isWordListId(id) ? ((await read(folder, id))?.words ?? null) : null)

export async function removeWordList(folder: string, id: unknown): Promise<void> {
  if (isWordListId(id)) await rm(join(folder, `${id}.json`), { force: true })
}
