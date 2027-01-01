import { beforeEach, describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import * as K from '../src/renderer/src/kdbx/database'
import { overviewOf } from '../src/renderer/src/engine/overview'
import { inspected } from '../src/renderer/src/selection'

let db: K.Kdbx
let root: K.Group
/** `day`: when it was changed last. */
const add = (title: string, day: number, group = root): K.Entry => {
  const e = K.addEntry(db, group)
  e.fields.set('Title', title)
  e.times.lastModTime = new Date(2026, 0, day)
  return e
}
const titles = (used: string[]): [string[], string[]] => {
  const v = overviewOf(db, used)
  return [v.used.map((r) => r.title), v.changed.map((r) => r.title)]
}

beforeEach(() => {
  db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
  root = db.getDefaultGroup()
})

describe('the Overview page (CR-096)', () => {
  it('shows the entries used last in that order, then the ones changed last', () => {
    const [a, b] = [add('a', 1), add('b', 2)]
    add('c', 3)
    add('d', 4)
    expect(titles([])).toEqual([[], ['d', 'c', 'b', 'a']])
    expect(titles([a.uuid.id, 'another database', b.uuid.id, a.uuid.id])).toEqual([['a', 'b'], ['d', 'c']])
  })

  it('leaves out the recycle bin and the templates', () => {
    const gone = add('gone', 9)
    K.removeItem(db, gone)
    const templates = K.addGroup(db, root)
    db.meta.entryTemplatesGroup = templates.uuid
    const template = add('template', 8, templates)
    add('kept', 1)
    expect(titles([gone.uuid.id, template.uuid.id])).toEqual([[], ['kept']])
  })

  it('shows twelve in all', () => {
    const ids = Array.from({ length: 15 }, (_, i) => add(`e${i}`, i + 1).uuid.id)
    const few = overviewOf(db, ids.slice(0, 5))
    expect([few.used.length, few.changed.length]).toEqual([5, 7])
    const many = overviewOf(db, ids)
    expect([many.used.length, many.changed.length]).toEqual([12, 0])
  })

  it('counts what needs attention, and sends no password', () => {
    const e = add('weak', 1)
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('abc'))
    e.times.expires = true
    e.times.expiryTime = new Date(Date.now() + 86_400_000)
    const v = overviewOf(db, [e.uuid.id])
    expect(v.attention).toEqual({ 'is:expired': 0, 'is:expiring': 1, 'is:weak': 1, 'has:expired-share': 0 })
    expect(v.used[0]).toMatchObject({ hasPassword: true, hasTotp: false })
    expect(JSON.stringify(v)).not.toContain('"abc"')
  })

  it('says the name and the description of the database', () => {
    expect(overviewOf(db, [])).toMatchObject({ name: 'T', description: '' })
    db.meta.desc = ' Family accounts\n'
    expect(overviewOf(db, []).description).toBe('Family accounts')
  })

  it('gives commands nothing to act on', () => {
    const s = { focus: 'entry' as const, multi: null, selectedEntryId: null, selectedGroupId: 'g', search: '' }
    expect(inspected(s)).toEqual({ kind: 'group', ids: ['g'] })
    expect(inspected({ ...s, overview: true })).toBeNull()
  })
})
