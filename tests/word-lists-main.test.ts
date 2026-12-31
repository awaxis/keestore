import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addWordList, listWordLists, removeWordList, wordsOf } from '../src/main/wordLists'

describe('the word lists of this computer (CR-094)', () => {
  let top = ''
  let dir = ''
  beforeEach(async () => {
    top = await mkdtemp(join(tmpdir(), 'keestore-words-'))
    dir = join(top, 'word-lists')
  })
  afterEach(() => rm(top, { recursive: true, force: true }))
  const words = (n: number, prefix = 'word'): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
  const file = async (name: string, data: string | Buffer): Promise<string> => {
    await writeFile(join(top, name), data)
    return join(top, name)
  }

  it('adds, reads and removes them, and knows the same words again', async () => {
    expect(await listWordLists(dir)).toEqual([])
    const a = await addWordList(dir, await file('Mots.txt', words(1200, 'été').join('\n')))
    expect(a).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), name: 'Mots', count: 1200 })
    const b = await addWordList(dir, await file('Copy.txt', words(1200, 'été').join('\r\n')))
    expect(b.id).toBe(a.id)
    await addWordList(dir, await file('Another.txt', words(1000).join('\n')))
    expect((await listWordLists(dir)).map((l) => [l.name, l.count])).toEqual([['Another', 1000], ['Copy', 1200]])
    expect(await wordsOf(dir, a.id)).toEqual(words(1200, 'été'))
    await removeWordList(dir, a.id)
    expect(await wordsOf(dir, a.id)).toBeNull()
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('reads UTF-16 and old Windows files', async () => {
    const text = words(1000, 'été').join('\n')
    const one = await addWordList(dir, await file('a.txt', text))
    const two = await addWordList(dir, await file('b.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])))
    const three = await addWordList(dir, await file('c.txt', Buffer.from(text, 'latin1')))
    expect([two.id, three.id]).toEqual([one.id, one.id])
  })

  it('refuses what is too small or too large', async () => {
    await expect(addWordList(dir, await file('few.txt', words(999).join('\n')))).rejects.toThrow(/999/)
    await expect(addWordList(dir, await file('big.txt', Buffer.alloc(4 * 1024 * 1024 + 1, 'a')))).rejects.toThrow(/4 MB/)
    expect(await listWordLists(dir)).toEqual([])
  })

  it('leaves out a changed file, and never leaves its folder', async () => {
    const { id } = await addWordList(dir, await file('a.txt', words(1000).join('\n')))
    const path = join(dir, `${id}.json`)
    await writeFile(path, (await readFile(path, 'utf8')).replace('word7"', 'other"'))
    expect(await wordsOf(dir, id)).toBeNull()
    expect(await listWordLists(dir)).toEqual([])
    for (const bad of ['../a', '', 3, null, 'eff-large']) {
      expect(await wordsOf(dir, bad)).toBeNull()
      await removeWordList(dir, bad)
    }
    expect(await readdir(top)).toContain('a.txt')
  })
})
