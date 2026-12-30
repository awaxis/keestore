import * as kdbxweb from 'kdbxweb'
import { describe, expect, it } from 'vitest'
import { mergeWithCustomData } from '../src/renderer/src/kdbx/customData'
import * as K from '../src/renderer/src/kdbx/database'
import { buildShare } from '../src/renderer/src/kdbx/share'
import { addSuggestedIcons, missingIcons } from '../src/renderer/src/kdbx/suggestedIcons'

const kdf = { memoryMiB: 1, iterations: 1, parallelism: 1 }
const names = (db: kdbxweb.Kdbx): string[] => K.customIconList(db).map((i) => i.name)
const make = (): kdbxweb.Kdbx => K.createDatabase('Icons', 'pw', null, kdf)
const reopen = async (db: kdbxweb.Kdbx): Promise<kdbxweb.Kdbx> => K.openDatabase(await K.saveDatabase(db), 'pw')
const customer = 'v38tQ+BPkGfFE+iThV8RCg=='
/** Dates are kept to the second in the file. */
const later = (db: kdbxweb.Kdbx, id: string, s: number): void => void (db.meta.customIcons.get(id)!.lastModified = new Date(Date.now() + s * 1000))

describe('suggested custom icons (CR-091)', () => {
  it('adds 24 small PNG images once, with fixed IDs and names', async () => {
    const db = make()
    const before = (await K.saveDatabase(db)).byteLength
    expect(addSuggestedIcons(db)).toBe(24)
    expect(addSuggestedIcons(db)).toBe(0)
    expect(names(db).slice(0, 3)).toEqual(['Customer', 'Work', 'User group'])
    for (const i of K.customIconList(db)) expect([...new Uint8Array(i.data).subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect((await K.saveDatabase(db)).byteLength - before).toBeLessThan(25_000)
    expect(K.customIconList(await reopen(db)).map((i) => i.id)).toEqual(K.customIconList(db).map((i) => i.id))
  })

  it('offers only what is missing: known by its ID, or by its image', () => {
    const db = make()
    addSuggestedIcons(db)
    const image = db.meta.customIcons.get(customer)!.data
    K.removeCustomIcon(db, customer)
    expect(missingIcons(db).map((i) => i.name)).toEqual(['Customer'])
    K.addCustomIcon(db, image, 'My own')
    expect(missingIcons(db)).toEqual([])
  })

  it('keeps unused icons through a merge, and doubles none', async () => {
    const a = make()
    const b = await reopen(a)
    addSuggestedIcons(a)
    const own = K.addCustomIcon(a, new Uint8Array([1, 2, 3]).buffer, 'Own')
    addSuggestedIcons(b)
    mergeWithCustomData(a, b)
    expect(a.meta.customIcons.size).toBe(25)
    expect(a.deletedObjects.some((d) => d.uuid?.id === own || d.uuid?.id === customer)).toBe(false)
    const c = await reopen(a)
    expect(c.meta.customIcons.size).toBe(25)
  })

  it('a deleted icon stays deleted after a merge, unless added again since', async () => {
    const a = make()
    addSuggestedIcons(a)
    const b = await reopen(a)
    later(b, customer, -60)
    K.removeCustomIcon(a, customer)
    // Both ways: the copy that deleted it, and the one that still has it.
    const c = await reopen(b)
    mergeWithCustomData(a, b)
    expect(a.meta.customIcons.has(customer)).toBe(false)
    mergeWithCustomData(c, await reopen(a))
    expect(c.meta.customIcons.has(customer)).toBe(false)
    expect(c.meta.customIcons.size).toBe(23)
    // Added again: the older deletion doesn't win.
    addSuggestedIcons(a)
    later(a, customer, 60)
    mergeWithCustomData(c, a)
    expect(c.meta.customIcons.has(customer)).toBe(true)
    mergeWithCustomData(a, b)
    expect(a.meta.customIcons.has(customer)).toBe(true)
  })

  it('an icon still used stays, even deleted in the other copy', async () => {
    const a = make()
    addSuggestedIcons(a)
    const b = await reopen(a)
    K.removeCustomIcon(a, customer)
    const e = b.createEntry(b.getDefaultGroup())
    e.customIcon = new kdbxweb.KdbxUuid(customer)
    mergeWithCustomData(a, b)
    expect(K.customIconUsage(a, customer)).toBe(1)
    expect(a.meta.customIcons.has(customer)).toBe(true)
  })

  it('a share and an exported group take only the icons they use', async () => {
    const db = make()
    addSuggestedIcons(db)
    const g = db.createGroup(db.getDefaultGroup(), 'G')
    const e = db.createEntry(g)
    e.customIcon = new kdbxweb.KdbxUuid(customer)
    expect(names(K.exportGroup(db, g, 'x', null, kdf))).toEqual(['Customer'])
    const share = buildShare(db, [e], { title: 'E', attachments: false }, new Uint8Array(32).buffer, '').db
    expect(names(share)).toEqual(['Customer'])
  })
})
