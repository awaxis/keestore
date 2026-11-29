import { defaultGeneratorPreset, sanitizePresets } from '../src/shared/api'
import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import {
  addCustomIcon,
  addEntry,
  addGroup,
  applyEntryDraft,
  applyGroupDraft,
  attachmentData,
  cloneEntry,
  cloneGroup,
  createDatabase,
  customIconList,
  customIconOf,
  customIconUsage,
  duplicateItem,
  entryDraft,
  fieldText,
  findEntry,
  formatUuid,
  generatePassword,
  groupDraft,
  isProtected,
  openDatabase,
  recycleBin,
  removeCustomIcon,
  removeItem,
  saveDatabase,
} from '../src/renderer/src/kdbx/database'

// Small KDF so the suite stays fast; real databases use defaultKdf.
const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

describe('database round trip', () => {
  it('creates, edits, saves and reopens a KDBX4 database', async () => {
    const db = createDatabase('Test', 'secret', null, fastKdf)
    expect(db.header.versionMajor).toBe(4)
    const root = db.getDefaultGroup()
    const internet = addGroup(db, root)
    applyGroupDraft(internet, { ...groupDraft(internet), name: 'Internet', notes: 'web logins' })

    const entry = addEntry(db, internet)
    const draft = entryDraft(entry)
    await applyEntryDraft(db, entry, {
      ...draft,
      title: 'Example',
      username: 'alice',
      password: 'p@ss',
      url: 'https://example.com',
      tags: ['web', ' work '],
      custom: [{ key: 'PIN', value: '1234', protected: true }],
      attachments: [{ name: 'note.txt', data: new TextEncoder().encode('hello').buffer as ArrayBuffer }]
    })
    expect(entry.history.length).toBe(1)

    const reopened = await openDatabase(await saveDatabase(db), 'secret')
    const e = findEntry(reopened, entry.uuid.id)!
    expect(fieldText(e, 'Title')).toBe('Example')
    expect(fieldText(e, 'UserName')).toBe('alice')
    expect(fieldText(e, 'Password')).toBe('p@ss')
    expect(isProtected(e, 'Password')).toBe(true)
    expect(fieldText(e, 'PIN')).toBe('1234')
    expect(isProtected(e, 'PIN')).toBe(true)
    expect(e.tags).toEqual(['web', 'work'])
    expect(e.parentGroup?.name).toBe('Internet')
    expect(e.parentGroup?.notes).toBe('web logins')
    expect(new TextDecoder().decode(attachmentData(e, 'note.txt')!)).toBe('hello')
  })

  it('rejects a wrong password with a readable message', async () => {
    const db = createDatabase('Test', 'right', null, fastKdf)
    await expect(openDatabase(await saveDatabase(db), 'wrong')).rejects.toThrow('Wrong password or key file.')
  })

  it('supports a key file', async () => {
    const keyFile = await kdbxweb.Credentials.createRandomKeyFile(2)
    const key = keyFile.buffer.slice(0) as ArrayBuffer
    const db = createDatabase('Test', 'pw', key, fastKdf)
    const data = await saveDatabase(db)
    await expect(openDatabase(data, 'pw')).rejects.toThrow()
    expect((await openDatabase(data, 'pw', key)).meta.name).toBe('Test')
  })
})

describe('recycle bin and search', () => {
  it('moves to the recycle bin first, then deletes permanently', () => {
    const db = createDatabase('Test', 'pw', null, fastKdf)
    const entry = addEntry(db, db.getDefaultGroup())
    removeItem(db, entry)
    const bin = recycleBin(db)!
    expect(entry.parentGroup).toBe(bin)
    removeItem(db, entry)
    expect(bin.entries).not.toContain(entry)
  })

})

describe('password generator', () => {
  it('respects length and includes each chosen character set', () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword({ length: 12, upper: true, lower: true, digits: true, symbols: false, excludeAmbiguous: true, include: '' })
      expect(pw).toHaveLength(12)
      expect(pw).toMatch(/[A-Z]/)
      expect(pw).toMatch(/[a-z]/)
      expect(pw).toMatch(/[0-9]/)
      expect(pw).not.toMatch(/[^A-Za-z0-9]/)
      expect(pw).not.toMatch(/[Il1O0o]/)
    }
  })

  it('adds the additional characters to the pool, whole', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword({ length: 30, upper: false, lower: false, digits: true, symbols: false, excludeAmbiguous: true, include: '€😀0\n' })
      const chars = [...pw]
      expect(chars).toHaveLength(30)
      chars.forEach((c) => seen.add(c))
      expect(pw).not.toMatch(/\n/)
    }
    expect(seen.has('€') && seen.has('😀')).toBe(true)
    expect(seen.has('0')).toBe(true) // asked for explicitly, so kept despite "avoid look-alikes"
  })

  it('uses only the additional characters when no set is checked', () => {
    const pw = generatePassword({ length: 8, upper: false, lower: false, digits: false, symbols: false, excludeAmbiguous: false, include: 'ab' })
    expect(pw).toMatch(/^[ab]{8}$/)
  })
})

describe('generator presets', () => {
  it('always keeps Default first and cleans the rest', () => {
    const out = sanitizePresets([
      { id: 'x', name: 'PIN', length: 1, upper: false, lower: 'yes', digits: true, include: 5 },
      { id: 'default', name: 'Renamed', length: 999 },
      { id: 'x', name: 'duplicate' },
      null
    ])
    expect(out.map((p) => p.id)).toEqual(['default', 'x'])
    expect(out[0]).toMatchObject({ name: 'Default', length: 64 })
    expect(out[1]).toMatchObject({ name: 'PIN', length: 4, upper: false, lower: true, include: '' })
    expect(sanitizePresets(undefined)).toEqual([defaultGeneratorPreset])
  })
})

describe('permanent deletion', () => {
  it('records a deleted object so the deletion survives a save', async () => {
    const db = createDatabase('Test', 'pw', null, fastKdf)
    const entry = addEntry(db, db.getDefaultGroup())
    removeItem(db, entry)
    removeItem(db, entry)
    const reopened = await openDatabase(await saveDatabase(db), 'pw')
    expect(findEntry(reopened, entry.uuid.id)).toBeUndefined()
    expect(reopened.deletedObjects.some((d) => d.uuid?.id === entry.uuid.id)).toBe(true)
  })
})

describe('copy, paste and duplicate', () => {
  it('duplicates an entry next to the original with a new identity and no history', async () => {
    const db = createDatabase('Test', 'secret', null, fastKdf)
    const root = db.getDefaultGroup()
    const a = addEntry(db, root)
    await applyEntryDraft(db, a, { ...entryDraft(a), title: 'Bank', password: 'pw', attachments: [{ name: 'f.txt', data: new TextEncoder().encode('hi').buffer as ArrayBuffer }] })
    const b = addEntry(db, root)
    expect(a.history.length).toBe(1)

    const copy = duplicateItem(a) as kdbxweb.KdbxEntry
    expect(root.entries.map((e) => e.uuid.id)).toEqual([a.uuid.id, copy.uuid.id, b.uuid.id])
    expect(copy.uuid.id).not.toBe(a.uuid.id)
    expect(fieldText(copy, 'Title')).toBe('Bank - Copy')
    expect(fieldText(copy, 'Password')).toBe('pw')
    expect(isProtected(copy, 'Password')).toBe(true)
    expect(copy.history).toEqual([])
    expect(new TextDecoder().decode(attachmentData(copy, 'f.txt')!)).toBe('hi')

    // Changing the copy leaves the original alone.
    await applyEntryDraft(db, copy, { ...entryDraft(copy), password: 'changed' })
    expect(fieldText(a, 'Password')).toBe('pw')

    const reopened = await openDatabase(await saveDatabase(db), 'secret')
    expect(reopened.getDefaultGroup().entries.map((e) => fieldText(e, 'Title'))).toEqual(['Bank', 'Bank - Copy', 'New Entry'])
  })

  it('copies a whole group tree as a detached snapshot and pastes it twice', () => {
    const db = createDatabase('Test', 'secret', null, fastKdf)
    const root = db.getDefaultGroup()
    const g = addGroup(db, root)
    g.name = 'Work'
    const sub = addGroup(db, g)
    addEntry(db, g)
    addEntry(db, sub)

    const snapshot = cloneGroup(g)
    expect(snapshot.parentGroup).toBeUndefined()
    g.name = 'Renamed after copy'

    const target = addGroup(db, root)
    const p1 = cloneGroup(snapshot, target)
    const p2 = cloneGroup(snapshot, target)
    expect(target.groups).toEqual([p1, p2])
    expect(p1.name).toBe('Work')
    expect(p1.uuid.id).not.toBe(p2.uuid.id)
    expect(p1.groups[0].parentGroup).toBe(p1)
    expect(p1.entries[0].parentGroup).toBe(p1)
    const ids = new Set([...root.allGroups()].map((x) => x.uuid.id).concat([...root.allEntries()].map((x) => x.uuid.id)))
    expect(ids.size).toBe([...root.allGroups()].length + [...root.allEntries()].length) // all unique
    expect(findEntry(db, p2.groups[0].entries[0].uuid.id)).toBe(p2.groups[0].entries[0])
    const pasted = cloneEntry(snapshot.entries[0], root)
    expect(pasted.parentGroup).toBe(root)
  })
})

describe('custom icons', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).buffer as ArrayBuffer

  it('stores custom icons, keeps them through a save, and removes them cleanly', async () => {
    const db = createDatabase('Test', 'secret', null, fastKdf)
    const root = db.getDefaultGroup()
    const e = addEntry(db, root)
    const g = addGroup(db, root)
    const id = addCustomIcon(db, png, 'Favicon')
    await applyEntryDraft(db, e, { ...entryDraft(e), customIcon: id })
    applyGroupDraft(g, { ...groupDraft(g), customIcon: id })
    expect(customIconUsage(db, id)).toBe(2)

    const reopened = await openDatabase(await saveDatabase(db), 'secret')
    const re = reopened.getDefaultGroup().entries[0]
    expect(customIconOf(reopened, re)).toBe(id)
    // Icon names are only part of KDBX 4.1; new databases are 4.0, so only the image survives.
    expect(customIconList(reopened)).toMatchObject([{ id }])
    expect(new Uint8Array(customIconList(reopened)[0].data)).toEqual(new Uint8Array(png))

    removeCustomIcon(db, id)
    expect(customIconList(db)).toEqual([])
    expect(e.customIcon).toBeUndefined()
    expect(g.customIcon).toBeUndefined()
    expect(entryDraft(e).customIcon).toBeNull()
  })

  it('choosing a standard icon clears the custom one', async () => {
    const db = createDatabase('Test', 'secret', null, fastKdf)
    const e = addEntry(db, db.getDefaultGroup())
    const id = addCustomIcon(db, png)
    await applyEntryDraft(db, e, { ...entryDraft(e), customIcon: id })
    await applyEntryDraft(db, e, { ...entryDraft(e), icon: 61, customIcon: null })
    expect(e.customIcon).toBeUndefined()
    expect(e.icon).toBe(61)
  })
})

describe('formatUuid', () => {
  it('shows the 16 raw bytes as 8-4-4-4-12 lowercase hex', () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0xa, 0xb, 0xc, 0xd, 0xe, 0xff])
    const uuid = new kdbxweb.KdbxUuid(bytes.buffer)
    expect(uuid.id).toBe('AAECAwQFBgcICQoLDA0O/w==')
    expect(formatUuid(uuid)).toBe('00010203-0405-0607-0809-0a0b0c0d0eff')
  })
})
