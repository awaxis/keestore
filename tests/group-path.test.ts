import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { collapsePath, groupPath, pathText } from '../src/renderer/src/kdbx/groupPath'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const names = (groups: K.Group[]): string[] => groups.map((g) => g.name ?? '')

function tree(): { db: K.Kdbx; root: K.Group; servers: K.Group } {
  const db = K.createDatabase('Vault', 'pw', null, kdf)
  const root = db.getDefaultGroup()
  let g = root
  for (const name of ['General', 'Business', 'WA-Design', 'IT', 'Servers']) g = db.createGroup(g, name)
  return { db, root, servers: g }
}

describe('group path in the inspector (CR-027)', () => {
  it("goes from the root's child down to the group, without the root", () => {
    const { servers } = tree()
    expect(names(groupPath(servers))).toEqual(['General', 'Business', 'WA-Design', 'IT', 'Servers'])
  })

  it('joins the names with a sign every system font has', () => {
    const { servers } = tree()
    expect(pathText(servers)).toBe('General \u203A Business \u203A WA-Design \u203A IT \u203A Servers')
  })

  it('shows the root when the item is in the root', () => {
    const { root } = tree()
    expect(names(groupPath(root))).toEqual(['Vault'])
  })

  it('a group directly under the root is alone', () => {
    const { db, root } = tree()
    expect(names(groupPath(db.createGroup(root, 'Email')))).toEqual(['Email'])
  })

  it('treats the recycle bin as any other group', () => {
    const { db, servers } = tree()
    const entry = db.createEntry(servers)
    db.remove(entry)
    const bin = entry.parentGroup!
    expect(bin).toBe(K.recycleBin(db))
    expect(groupPath(bin)).toEqual([bin])
  })

  it('a long path keeps the first and the last two', () => {
    expect(collapsePath(['a', 'b', 'c', 'd', 'e'])).toEqual(['a', null, 'd', 'e'])
    expect(collapsePath(['a', 'b', 'c', 'd'])).toEqual(['a', null, 'c', 'd'])
    expect(collapsePath(['a', 'b', 'c'])).toEqual(['a', 'b', 'c'])
    expect(collapsePath(['a'])).toEqual(['a'])
  })
})
