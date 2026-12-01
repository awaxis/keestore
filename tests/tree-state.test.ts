import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addGroup, createDatabase, markSaved, mergeFromDisk, openDatabase, saveDatabase } from '../src/renderer/src/kdbx/database'
import { expandedGroups, groupIds, storeExpanded, treeState } from '../src/renderer/src/kdbx/treeState'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function sample(): { db: kdbxweb.Kdbx; root: kdbxweb.KdbxGroup; a: kdbxweb.KdbxGroup; b: kdbxweb.KdbxGroup; leaf: kdbxweb.KdbxGroup } {
  const db = createDatabase('Tree', 'pw', null, fastKdf)
  const root = db.getDefaultGroup()
  const a = addGroup(db, root)
  const b = addGroup(db, root)
  const leaf = addGroup(db, a)
  addGroup(db, b)
  return { db, root, a, b, leaf }
}
const id = (g: kdbxweb.KdbxGroup): string => g.uuid.id

describe('state of the group tree', () => {
  for (const version of [3, 4] as const) {
    it(`is found again after saving (KDBX ${version})`, async () => {
      const { db, root, a, b } = sample()
      if (version === 3) {
        db.setVersion(3)
        db.setKdf(kdbxweb.Consts.KdfId.Aes)
      }
      storeExpanded(db, new Set([id(root), id(b)]))
      const again = expandedGroups(await openDatabase(await saveDatabase(db), 'pw'))
      expect([again.has(id(root)), again.has(id(a)), again.has(id(b))]).toEqual([true, false, true])
    })
  }

  it('leaves the root, groups without subgroups and dates alone', () => {
    const { db, root, a, leaf } = sample()
    root.expanded = false
    leaf.expanded = true
    a.times.lastModTime = new Date(1000)
    storeExpanded(db, new Set([id(root)]))
    expect([root.expanded, leaf.expanded, a.expanded, a.times.lastModTime.getTime()]).toEqual([false, true, false, 1000])
    expect(expandedGroups(db).has(id(root))).toBe(true)
  })

  it('a group without a stored value is collapsed', () => {
    const { db, a } = sample()
    a.expanded = undefined
    expect(expandedGroups(db).has(id(a))).toBe(false)
  })

  it('keeps the tree of before, and takes the state of the file for other groups', () => {
    const { db, root, a, b } = sample()
    const before = treeState(db, new Set([id(a)]))
    b.expanded = true
    const open = addGroup(db, root)
    open.expanded = true
    const closed = addGroup(db, root)
    closed.expanded = false
    const now = expandedGroups(db, before)
    expect([root, a, b, open, closed].map((g) => now.has(id(g)))).toEqual([false, true, false, true, false])
  })

  it('a difference in the tree alone does not need saving', async () => {
    const { db, a } = sample()
    const file = await saveDatabase(db)
    markSaved(db)
    storeExpanded(db, new Set())
    expect(a.expanded).toBe(false)
    expect(await mergeFromDisk(db, file)).toBe(false)
  })

  it('a group added elsewhere keeps its state when merged', async () => {
    const { db, root, b } = sample()
    const file = await saveDatabase(db)
    markSaved(db)
    const other = await openDatabase(file, 'pw')
    const added = addGroup(other, other.getDefaultGroup())
    addGroup(other, added)
    added.expanded = true
    const known = groupIds(db)
    await mergeFromDisk(db, await saveDatabase(other))
    const now = expandedGroups(db, { expanded: new Set([id(root)]), known })
    expect([root, b].map((g) => now.has(id(g)))).toEqual([true, false])
    expect(now.has(id(added))).toBe(true)
    storeExpanded(db, now)
    expect(db.getGroup(added.uuid)?.expanded).toBe(true)
  })
})
