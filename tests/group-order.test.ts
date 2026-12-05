import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { dropPlace } from '../src/renderer/src/dropPlace'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
let shown: K.Kdbx
/** The groups in the order the tree shows them: the bin last, wherever it is in the file. */
const names = (g: K.Group): string[] => K.childGroups(shown, g).map((c) => c.name ?? '')

function tree(): { db: K.Kdbx; root: K.Group; g: Record<string, K.Group> } {
  const db = K.createDatabase('Vault', 'pw', null, kdf)
  const root = db.getDefaultGroup()
  const g: Record<string, K.Group> = {}
  for (const name of ['A', 'B', 'C', 'D']) g[name] = db.createGroup(root, name)
  shown = db
  g.Bin = K.recycleBin(db)!
  g.A1 = db.createGroup(g.A, 'A1')
  g.A2 = db.createGroup(g.A, 'A2')
  return { db, root, g }
}

describe('placing groups (CR-038)', () => {
  it('puts a group before or after a sibling', () => {
    const { db, root, g } = tree()
    expect(K.placeGroups(db, [g.D], g.B, 'before')).toBe(true)
    expect(names(root)).toEqual(['A', 'D', 'B', 'C', 'Recycle Bin'])
    expect(K.placeGroups(db, [g.A], g.C, 'after')).toBe(true)
    expect(names(root)).toEqual(['D', 'B', 'C', 'A', 'Recycle Bin'])
  })

  it('goes to either end of the list, the bin staying last', () => {
    const { db, root, g } = tree()
    K.placeGroups(db, [g.C], g.A, 'before')
    expect(names(root)).toEqual(['C', 'A', 'B', 'D', 'Recycle Bin'])
    K.placeGroups(db, [g.C], g.D, 'after')
    expect(names(root)).toEqual(['A', 'B', 'D', 'C', 'Recycle Bin'])
    // Dropped before the bin, it is the last group before it.
    K.placeGroups(db, [g.A], g.Bin, 'before')
    expect(names(root)).toEqual(['B', 'D', 'C', 'A', 'Recycle Bin'])
  })

  it('keeps the bin last even when it is not last in the file', () => {
    const { db, root, g } = tree()
    root.groups.splice(root.groups.indexOf(g.Bin), 1)
    root.groups.unshift(g.Bin)
    K.placeGroups(db, [g.A], g.B, 'after')
    expect(names(root)).toEqual(['B', 'A', 'C', 'D', 'Recycle Bin'])
    expect(root.groups.at(-1)).toBe(g.Bin)
  })

  it('moves a group into another parent at a place', () => {
    const { db, root, g } = tree()
    expect(K.placeGroups(db, [g.D], g.A2, 'before')).toBe(true)
    expect(names(g.A)).toEqual(['A1', 'D', 'A2'])
    expect(g.D.parentGroup).toBe(g.A)
    expect(names(root)).toEqual(['A', 'B', 'C', 'Recycle Bin'])
  })

  it('puts a group into another at the end, as before CR-038', () => {
    const { db, g } = tree()
    expect(K.placeGroups(db, [g.B], g.A, 'into')).toBe(true)
    expect(names(g.A)).toEqual(['A1', 'A2', 'B'])
    // Already there: nothing changes.
    expect(K.placeGroups(db, [g.B], g.A, 'into')).toBe(false)
  })

  it('moves several groups together, in tree order', () => {
    const { db, root, g } = tree()
    expect(K.placeGroups(db, [g.D, g.A1, g.B], g.C, 'after')).toBe(true)
    expect(names(root)).toEqual(['A', 'C', 'A1', 'B', 'D', 'Recycle Bin'])
    expect(names(g.A)).toEqual(['A2'])
  })

  it('refuses the root, the bin, the target itself, and a group into its own descendant', () => {
    const { db, root, g } = tree()
    expect(K.placeGroups(db, [root], g.A, 'before')).toBe(false)
    expect(K.placeGroups(db, [g.Bin], g.A, 'before')).toBe(false)
    expect(K.placeGroups(db, [g.A], g.A, 'after')).toBe(false)
    expect(K.placeGroups(db, [g.A], g.A1, 'after')).toBe(false)
    expect(K.placeGroups(db, [g.A], g.A1, 'into')).toBe(false)
    expect(K.placeGroups(db, [g.A], root, 'before')).toBe(false)
    expect(names(root)).toEqual(['A', 'B', 'C', 'D', 'Recycle Bin'])
  })

  it('reports no change when the order stays the same', () => {
    const { db, g } = tree()
    expect(K.placeGroups(db, [g.B], g.A, 'after')).toBe(false)
    expect(K.placeGroups(db, [g.B], g.C, 'before')).toBe(false)
  })

  it('keeps the new order after saving and opening again', async () => {
    const { db, g } = tree()
    K.placeGroups(db, [g.D], g.A, 'before')
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    shown = back
    expect(names(back.getDefaultGroup())).toEqual(['D', 'A', 'B', 'C', 'Recycle Bin'])
  })
})

describe('Move Up and Move Down (CR-038)', () => {
  it('swaps a group with its neighbour', () => {
    const { db, root, g } = tree()
    expect(K.moveGroupBy(db, g.B, -1)).toBe(true)
    expect(names(root)).toEqual(['B', 'A', 'C', 'D', 'Recycle Bin'])
    expect(K.moveGroupBy(db, g.B, 1)).toBe(true)
    expect(names(root)).toEqual(['A', 'B', 'C', 'D', 'Recycle Bin'])
  })

  it('stops at either end, and never passes the bin', () => {
    const { db, root, g } = tree()
    expect(K.moveGroupBy(db, g.A, -1)).toBe(false)
    expect(K.moveGroupBy(db, g.D, 1)).toBe(false)
    expect(K.moveGroupBy(db, g.Bin, -1)).toBe(false)
    expect(K.moveGroupBy(db, root, 1)).toBe(false)
    expect(names(root)).toEqual(['A', 'B', 'C', 'D', 'Recycle Bin'])
  })
})

describe('where a drag over a row drops (CR-038)', () => {
  const group = { groups: true, root: false, bin: false }
  it('splits the row in quarters for groups', () => {
    expect(dropPlace(2, 24, group)).toBe('before')
    expect(dropPlace(12, 24, group)).toBe('into')
    expect(dropPlace(22, 24, group)).toBe('after')
  })
  it('drops entries only into a group', () => {
    expect(dropPlace(2, 24, { ...group, groups: false })).toBe('into')
    expect(dropPlace(22, 24, { ...group, groups: false })).toBe('into')
  })
  it('drops only into the root, and never after the bin', () => {
    expect(dropPlace(2, 24, { ...group, root: true })).toBe('into')
    expect(dropPlace(22, 24, { ...group, bin: true })).toBe('before')
  })
})
