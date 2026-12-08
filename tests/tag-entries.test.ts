import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import * as Q from '../src/renderer/src/kdbx/search'
import * as U from '../src/renderer/src/undo'
import { changedTags, hasTag } from '../src/renderer/src/kdbx/tags'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

describe('tags of several entries (CR-053)', () => {
  it('adds a tag once and removes it whatever its case; null when nothing changes', () => {
    expect(changedTags(['Work'], ['Bank'], [])).toEqual(['Work', 'Bank'])
    expect(changedTags(['Work', 'bank'], ['Bank'], [])).toBeNull()
    expect(changedTags(['Work', 'bank'], [], ['BANK'])).toEqual(['Work'])
    expect(changedTags(['Work'], [], ['Bank'])).toBeNull()
    expect(hasTag(['Work'], 'work')).toBe(true)
  })

  it('changing tags is an edit: a history version per entry, and one undo step puts them all back', () => {
    const db = K.createDatabase('T', 'pw', null, kdf)
    const root = db.getDefaultGroup()
    const a = K.addEntry(db, root)
    const b = K.addEntry(db, root)
    a.tags = ['Bank']
    const label = 'Add Tag'
    const steps: U.Step[] = []
    for (const e of [a, b]) {
      const next = changedTags(e.tags, ['Bank'], [])
      if (!next) continue
      const before = K.entrySnapshot(e)
      K.setEntryTags(db, e, next)
      steps.push(U.entryEdited(db, label, e, before))
    }
    expect(steps).toHaveLength(1)
    expect(b.tags).toEqual(['Bank'])
    expect(b.history).toHaveLength(1)
    expect(a.history).toHaveLength(0)
    U.record('doc', U.together(label, steps))
    U.undoStep('doc')
    expect(b.tags).toEqual([])
    expect(Q.allTags(db)).toEqual([{ tag: 'Bank', count: 1 }])
  })
})

describe('pinned search names (CR-053)', () => {
  const defaults = Q.defaultSearchOptions
  it('a name is shown instead of the query; an empty name shows the query again', () => {
    const db = K.createDatabase('T', 'pw', null, kdf)
    Q.pinSearch(db, 'notes:.', defaults)
    Q.namePinnedSearch(db, 'notes:.', '  With Notes ')
    expect(Q.pinnedSearches(db)).toEqual([{ query: 'notes:.', options: defaults, name: 'With Notes' }])
    Q.namePinnedSearch(db, 'notes:.', '  ')
    expect(Q.pinnedSearches(db)).toEqual([{ query: 'notes:.', options: defaults }])
  })
  it('naming a search that is not pinned changes nothing', () => {
    const db = K.createDatabase('T', 'pw', null, kdf)
    Q.namePinnedSearch(db, '.', 'All Entries')
    expect(Q.pinnedSearches(db)).toEqual([])
  })
})
