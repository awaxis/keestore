import { beforeEach, describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import * as U from '../src/renderer/src/undo'
import { pushHistory } from '../src/renderer/src/kdbx/itemData'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const title = (e: K.Entry): string => K.fieldText(e, 'Title')
const titles = (g: K.Group): string[] => g.entries.map(title)
const names = (g: K.Group): string[] => g.groups.map((x) => x.name ?? '')

let db: K.Kdbx
let root: K.Group
let a: K.Group
let b: K.Group
let doc = 0
let id: string

function entry(group: K.Group, name: string): K.Entry {
  const e = K.addEntry(db, group)
  e.fields.set('Title', name)
  return e
}

beforeEach(() => {
  db = K.createDatabase('T', 'pw', null, kdf)
  root = db.getDefaultGroup()
  a = K.addGroup(db, root)
  a.name = 'A'
  b = K.addGroup(db, root)
  b.name = 'B'
  id = `doc-${++doc}`
})

describe('undo and redo (CR-048)', () => {
  it('puts moved entries back at their places, in order, and moves them again', () => {
    const [one, two, three] = ['one', 'two', 'three'].map((n) => entry(a, n))
    U.record(id, U.moving(db, 'Move', [one, three], () => [one, three].forEach((e) => db.move(e, b))))
    expect(titles(a)).toEqual(['two'])
    expect(U.undoStep(id)).toEqual({ kind: 'entry', item: three })
    expect(titles(a)).toEqual(['one', 'two', 'three'])
    expect(titles(b)).toEqual([])
    U.redoStep(id)
    expect(titles(b)).toEqual(['one', 'three'])
    expect(two.parentGroup).toBe(a)
  })

  it('gives back an entry deleted for good, without its deletion record', () => {
    const e = entry(a, 'gone')
    U.record(id, U.moving(db, 'Delete', [e], () => K.removeItem(db, e)))
    expect(e.parentGroup).toBe(K.recycleBin(db))
    U.record(id, U.moving(db, 'Delete', [e], () => K.removeItem(db, e)))
    expect(e.parentGroup).toBeUndefined()
    expect(db.deletedObjects.some((d) => d.uuid?.id === e.uuid.id)).toBe(true)
    U.undoStep(id)
    expect(e.parentGroup).toBe(K.recycleBin(db))
    expect(db.deletedObjects.some((d) => d.uuid?.id === e.uuid.id)).toBe(false)
    U.undoStep(id)
    expect(titles(a)).toEqual(['gone'])
    U.redoStep(id)
    U.redoStep(id)
    expect(K.findEntry(db, e.uuid.id)).toBeUndefined()
    expect(db.deletedObjects.some((d) => d.uuid?.id === e.uuid.id)).toBe(true)
  })

  it('undoes an add by moving to the recycle bin, and redo puts it back', () => {
    const e = entry(a, 'new')
    U.record(id, U.created(db, 'Add Entry', [e]))
    U.undoStep(id)
    expect(e.parentGroup).toBe(K.recycleBin(db))
    U.redoStep(id)
    expect(e.parentGroup).toBe(a)
  })

  it('undoes an edit with a new edit: the history keeps every version', () => {
    const e = entry(a, 'before')
    const before = K.entrySnapshot(e)
    pushHistory(e)
    e.fields.set('Title', 'after')
    U.record(id, U.entryEdited(db, 'Edit', e, before))
    expect(e.history.length).toBe(1)
    U.undoStep(id)
    expect(title(e)).toBe('before')
    expect(e.history.map(title)).toEqual(['before', 'after'])
    U.redoStep(id)
    expect(title(e)).toBe('after')
    expect(e.history.length).toBe(3)
  })

  it('undoes a group edit and a deleted version', () => {
    const before = K.groupDraft(a)
    a.name = 'Renamed'
    U.record(id, U.groupEdited('Edit', a, before))
    const e = entry(a, 'v')
    pushHistory(e)
    e.fields.set('Title', 'w')
    const version = e.history[0]
    K.deleteHistory(e, 0)
    U.record(id, U.versionDeleted('Delete Version', e, 0, version))
    U.undoStep(id)
    expect(e.history).toEqual([version])
    U.undoStep(id)
    expect(a.name).toBe('A')
    U.redoStep(id)
    expect(a.name).toBe('Renamed')
  })

  it('puts reordered groups back in their order, the recycle bin included', () => {
    const order = names(root)
    U.record(id, U.moving(db, 'Move', [b], () => K.moveGroupBy(db, b, -1)))
    expect(names(root).indexOf('B')).toBeLessThan(names(root).indexOf('A'))
    U.undoStep(id)
    expect(names(root)).toEqual(order)
    U.redoStep(id)
    expect(names(root).indexOf('B')).toBeLessThan(names(root).indexOf('A'))
  })

  it('names the next steps, forgets redo after a new change, keeps at most the limit, and forgets all', () => {
    const e = entry(a, 'x')
    expect(U.nextLabels(id)).toEqual({ undo: null, redo: null })
    U.record(id, U.created(db, 'Add Entry', [e]))
    U.undoStep(id)
    expect(U.nextLabels(id)).toEqual({ undo: null, redo: 'Add Entry' })
    U.record(id, U.moving(db, 'Move', [b], () => K.moveGroupBy(db, b, -1)))
    expect(U.nextLabels(id)).toEqual({ undo: 'Move', redo: null })
    for (let i = 0; i < U.MAX_STEPS + 5; i++) U.record(id, { label: `s${i}`, undo: () => null, redo: () => null })
    let n = 0
    while (U.undoStep(id) !== undefined) n++
    expect(n).toBe(U.MAX_STEPS)
    expect(U.forget(id)).toBe(true)
    expect(U.nextLabels(id)).toEqual({ undo: null, redo: null })
  })

  it('undoes several steps as one, in reverse order', () => {
    const e = entry(a, 'one')
    const before = K.entrySnapshot(e)
    const at = U.placesOf(db, [e])
    pushHistory(e)
    e.fields.set('Title', 'template')
    db.move(e, b)
    U.record(id, U.together('Make Template', [U.entryEdited(db, '', e, before), U.movedSince(db, '', at)]))
    U.undoStep(id)
    expect(e.parentGroup).toBe(a)
    expect(title(e)).toBe('one')
  })
})
