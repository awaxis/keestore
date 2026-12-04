import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import * as Q from '../src/renderer/src/kdbx/search'
import { draftTags, insertTags, parseTags, spelled, suggestTags } from '../src/renderer/src/kdbx/tags'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

describe('tags field with chips (CR-028)', () => {
  it('reads the field: trimmed, no empty tags, no repeats whatever the case', () => {
    expect(parseTags(' Work ,, home,  ')).toEqual(['Work', 'home'])
    expect(parseTags('Work, work, WORK')).toEqual(['Work'])
    expect(parseTags('')).toEqual([])
  })

  it('a typed tag takes the spelling the database has', () => {
    expect(spelled(['Business', 'dev'], 'business')).toBe('Business')
    expect(spelled(['Business'], 'Home')).toBe('Home')
  })

  it('puts tags among the chips at the place of the text, without repeats', () => {
    expect(insertTags(['a', 'd'], 1, ['b', 'c'])).toEqual({ chips: ['a', 'b', 'c', 'd'], at: 3 })
    expect(insertTags(['a', 'b'], 2, ['A', 'c', 'C'])).toEqual({ chips: ['a', 'b', 'c'], at: 3 })
    expect(insertTags([], 5, ['x'])).toEqual({ chips: ['x'], at: 1 })
  })

  it('the draft holds what is being typed, so saving keeps it', () => {
    expect(draftTags(['a', 'd'], 1, 'b, c', [])).toEqual(['a', 'b', 'c', 'd'])
    expect(draftTags(['a'], 1, 'work ', ['Work'])).toEqual(['a', 'Work'])
    expect(draftTags(['a'], 1, '  ', [])).toEqual(['a'])
  })

  it("offers the database's tags the chips don't have, those starting with the text first", () => {
    const known = ['Business', 'dev', 'Home', 'Webshop', 'Work']
    expect(suggestTags(known, ['work'], 'w')).toEqual(['Webshop'])
    expect(suggestTags(known, [], 'h')).toEqual(['Home', 'Webshop'])
    expect(suggestTags(known, [], 'o')).toEqual(['Home', 'Webshop', 'Work'])
    expect(suggestTags(known, [], 'wo')).toEqual(['Work'])
    expect(suggestTags(known, ['dev'], '')).toEqual(['Business', 'Home', 'Webshop', 'Work'])
    expect(suggestTags(known, [], 'zz')).toEqual([])
  })

  it("the database's tags leave out the recycle bin and merge case, as in the sidebar", () => {
    const db = K.createDatabase('T', 'pw', null, kdf)
    const root = db.getDefaultGroup()
    const add = (tags: string[]): K.Entry => {
      const e = db.createEntry(root)
      e.tags = tags
      return e
    }
    add(['Work', 'dev'])
    add(['work'])
    db.remove(add(['Gone']))
    expect(Q.allTags(db).map((c) => c.tag)).toEqual(['dev', 'Work'])
  })
})
