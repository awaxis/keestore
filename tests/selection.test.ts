import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { extendBy, extendTo, prune, selectAll, toggle, type Rows, type Selection } from '../src/renderer/src/selection'

const list: Rows = { all: [...'abcdef'], allowed: () => true }
// As in the tree: r is the root, b the bin and x a group inside it.
const tree: Rows = { all: [...'rcdbx'], allowed: (id) => id !== 'r' && id !== 'b' }
const one = (id: string): Selection => ({ ids: [id], lead: id, anchor: id })
const str = (s: Selection): string => `${s.ids.join('')} ${s.lead} ${s.anchor}`

describe('selecting several rows', () => {
  it('adds and removes rows, in the order shown', () => {
    const two = toggle(one('d'), 'b', list)
    expect(str(two)).toBe('bd b b')
    expect(str(toggle(two, 'b', list))).toBe('d d d')
    expect(str(toggle(one('a'), 'a', list))).toBe(' null null')
  })
  it('selects ranges from the same anchor, both ways', () => {
    const s = extendTo(one('c'), 'e', list)
    expect(str(s)).toBe('cde e c')
    expect(str(extendTo(s, 'a', list))).toBe('abc a c')
    expect(str(extendTo(toggle(one('a'), 'c', list), 'e', list))).toBe('cde e c')
    expect(str(extendTo({ ids: [], lead: null, anchor: null }, 'b', list))).toBe('b b b')
    expect(str(extendTo({ ids: ['a'], lead: 'a', anchor: 'gone' }, 'b', list))).toBe('ab b a')
  })
  it('grows and shrinks with the keyboard, and stops at the ends', () => {
    const s = extendBy(extendBy(one('b'), 1, list), 1, list)
    expect(str(s)).toBe('bcd d b')
    expect(str(extendBy(s, -1, list))).toBe('bc c b')
    expect(str(extendBy(one('f'), 1, list))).toBe('f f f')
    expect(str(extendBy(one('a'), -1, list))).toBe('a a a')
  })
  it('never includes the root or the bin', () => {
    expect(str(toggle(one('r'), 'c', tree))).toBe('c c c')
    expect(str(toggle(one('c'), 'b', tree))).toBe('c c c')
    expect(str(extendTo(one('r'), 'd', tree))).toBe('cd d r')
    expect(str(extendTo(one('c'), 'b', tree))).toBe('cd d c')
    expect(str(extendBy(one('d'), 1, tree))).toBe('dx x d')
    expect(selectAll(tree).ids.join('')).toBe('cdx')
  })
  it('drops what is no longer shown', () => {
    const s = extendTo(one('b'), 'e', list)
    expect(prune(s, list)).toBe(s)
    expect(str(prune(s, { ...list, all: [...'acdf'] }))).toBe('cd d d')
    expect(str(prune(s, { ...list, all: [...'abe'] }))).toBe('be e b')
    expect(prune(s, { ...list, all: [] }).lead).toBeNull()
  })
})

describe('the items an action on several applies to', () => {
  it('leaves out the root, the bin, groups inside another one, and what is gone', () => {
    const db = K.createDatabase('Test', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    const root = db.getDefaultGroup()
    const a = K.addGroup(db, root)
    const deep = K.addGroup(db, K.addGroup(db, a))
    const b = K.addGroup(db, root)
    const e = K.addEntry(db, a)
    K.removeItem(db, K.addEntry(db, root))
    const ids = [root, K.recycleBin(db)!, deep, a, b].map((g) => g.uuid.id)
    expect(K.itemsOf(db, 'group', [...ids, 'gone'])).toEqual([a, b])
    expect(K.itemsOf(db, 'group', [deep.uuid.id])).toEqual([deep])
    expect(K.itemsOf(db, 'entry', ['gone', e.uuid.id])).toEqual([e])
  })
})
