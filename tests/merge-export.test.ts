import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import {
  addCustomIcon,
  addEntry,
  applyEntryDraft,
  createDatabase,
  emptyRecycleBin,
  entryDraft,
  exportGroup,
  fieldText,
  fileHash,
  markSaved,
  mergeFromDisk,
  openDatabase,
  recycleBin,
  removeItem,
  saveDatabase
} from '../src/renderer/src/kdbx/database'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

async function edit(db: kdbxweb.Kdbx, e: kdbxweb.KdbxEntry, patch: Partial<ReturnType<typeof entryDraft>>): Promise<void> {
  await applyEntryDraft(db, e, { ...entryDraft(e), ...patch })
}
const byTitle = (db: kdbxweb.Kdbx, title: string): kdbxweb.KdbxEntry | undefined =>
  [...db.getDefaultGroup().allEntries()].find((e) => fieldText(e, 'Title') === title)
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5))
/** KDBX stores times to the second: give each side's edit a distinct, later time. */
const later = (e: kdbxweb.KdbxEntry, seconds: number): void => {
  e.times.lastModTime = new Date(Date.now() + seconds * 1000)
}

describe('merging changes made elsewhere', () => {
  it('keeps changes from both sides, item by item', async () => {
    const base = createDatabase('Shared', 'pw', null, fastKdf)
    const a0 = addEntry(base, base.getDefaultGroup())
    await edit(base, a0, { title: 'Alpha', password: 'a1' })
    const b0 = addEntry(base, base.getDefaultGroup())
    await edit(base, b0, { title: 'Beta', password: 'b1' })
    const c0 = addEntry(base, base.getDefaultGroup())
    await edit(base, c0, { title: 'Gamma' })
    const file = await saveDatabase(base)

    // Two copies of the same file, as on two computers.
    const here = await openDatabase(file, 'pw')
    const there = await openDatabase(file, 'pw')
    await tick()
    await edit(there, byTitle(there, 'Beta')!, { password: 'b2-there' })
    later(byTitle(there, 'Beta')!, 5)
    const gammaThere = byTitle(there, 'Gamma')!
    removeItem(there, gammaThere)
    gammaThere.times.locationChanged = new Date(Date.now() + 5000)
    const n = addEntry(there, there.getDefaultGroup())
    await edit(there, n, { title: 'New there' })
    const thereFile = await saveDatabase(there)
    await tick()
    await edit(here, byTitle(here, 'Alpha')!, { password: 'a2-here' })
    later(byTitle(here, 'Alpha')!, 5)

    expect(await fileHash(thereFile)).not.toBe(await fileHash(file))
    await mergeFromDisk(here, thereFile)
    expect(fieldText(byTitle(here, 'Alpha')!, 'Password')).toBe('a2-here')
    expect(fieldText(byTitle(here, 'Beta')!, 'Password')).toBe('b2-there')
    expect(byTitle(here, 'New there')).toBeTruthy()
    const gamma = byTitle(here, 'Gamma')
    expect(!gamma || gamma.parentGroup === recycleBin(here)).toBe(true)
    // History from both sides is kept.
    expect(byTitle(here, 'Beta')!.history.length).toBeGreaterThanOrEqual(2)

    // The merged result saves and reopens.
    markSaved(here)
    const reopened = await openDatabase(await saveDatabase(here), 'pw')
    expect(fieldText(byTitle(reopened, 'Beta')!, 'Password')).toBe('b2-there')
  })

  it('refuses a file whose master key changed', async () => {
    const db = createDatabase('Shared', 'pw', null, fastKdf)
    const file = await saveDatabase(db)
    const other = await openDatabase(file, 'pw')
    await other.credentials.setPassword(kdbxweb.ProtectedValue.fromString('changed'))
    await expect(mergeFromDisk(db, await saveDatabase(other))).rejects.toThrow('different master key')
  })
})

describe('export and recycle bin', () => {
  it('exports a group with its entries, subgroups, attachments and icons', async () => {
    const db = createDatabase('Main', 'pw', null, fastKdf)
    const work = db.createGroup(db.getDefaultGroup(), 'Work')
    const sub = db.createGroup(work, 'Servers')
    const e = addEntry(db, work)
    await edit(db, e, { title: 'VPN', password: 'v1', attachments: [{ name: 'cert.pem', data: new TextEncoder().encode('CERT').buffer }] })
    await edit(db, e, { password: 'v2' })
    const iconId = addCustomIcon(db, new Uint8Array([137, 80, 78, 71]).buffer, 'icon')
    e.customIcon = new kdbxweb.KdbxUuid(iconId)
    addEntry(db, sub).fields.set('Title', 'Box')
    addEntry(db, db.getDefaultGroup()).fields.set('Title', 'Outside')

    const out = exportGroup(db, work, 'export-pw', null, fastKdf)
    const reopened = await openDatabase(await saveDatabase(out), 'export-pw')
    const root = reopened.getDefaultGroup()
    expect(root.name).toBe('Work')
    expect(root.groups.map((g) => g.name)).toContain('Servers')
    const vpn = byTitle(reopened, 'VPN')!
    expect(fieldText(vpn, 'Password')).toBe('v2')
    expect(vpn.history.length).toBe(e.history.length)
    expect(vpn.binaries.has('cert.pem')).toBe(true)
    expect(vpn.customIcon && reopened.meta.customIcons.has(vpn.customIcon.id)).toBe(true)
    expect(byTitle(reopened, 'Box')).toBeTruthy()
    expect(byTitle(reopened, 'Outside')).toBeUndefined()
    // The source is untouched.
    expect(byTitle(db, 'VPN')!.parentGroup).toBe(work)
  })

  it('empties the recycle bin for good', () => {
    const db = createDatabase('Main', 'pw', null, fastKdf)
    const a = addEntry(db, db.getDefaultGroup())
    const g = db.createGroup(db.getDefaultGroup(), 'Old')
    removeItem(db, a)
    removeItem(db, g)
    const bin = recycleBin(db)!
    expect(bin.entries.length + bin.groups.length).toBe(2)
    expect(emptyRecycleBin(db)).toBe(2)
    expect(bin.entries.length + bin.groups.length).toBe(0)
    expect(db.deletedObjects.some((d) => d.uuid?.equals(a.uuid))).toBe(true)
  })
})

describe('copying between databases', () => {
  it('pastes an entry and a group with their attachments into another database', async () => {
    const { importItem, cloneEntry } = await import('../src/renderer/src/kdbx/database')
    const a = createDatabase('A', 'pw', null, fastKdf)
    const b = createDatabase('B', 'pw', null, fastKdf)
    const g = a.createGroup(a.getDefaultGroup(), 'Team')
    const e = addEntry(a, g)
    await edit(a, e, { title: 'Doc', attachments: [{ name: 'f.txt', data: new TextEncoder().encode('hello').buffer }] })
    // Pasting uses a detached copy made at copy time.
    const pasted = importItem(b, a, cloneEntry(e), b.getDefaultGroup())
    const group = importItem(b, a, g, b.getDefaultGroup())
    const reopened = await openDatabase(await saveDatabase(b), 'pw')
    expect(byTitle(reopened, 'Doc')).toBeTruthy()
    const copies = [...reopened.getDefaultGroup().allEntries()].filter((x) => fieldText(x, 'Title') === 'Doc')
    expect(copies).toHaveLength(2)
    for (const c of copies) expect(new TextDecoder().decode(new Uint8Array((c.binaries.get('f.txt') as { value: ArrayBuffer }).value))).toBe('hello')
    expect(pasted.uuid.equals(e.uuid)).toBe(false)
    expect(group.name).toBe('Team')
  })
})
