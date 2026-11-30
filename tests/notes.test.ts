import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import * as K from '../src/renderer/src/kdbx/database'
import { noteParts, notesMonospace } from '../src/renderer/src/kdbx/notes'

const links = (s: string): string[] => noteParts(s).filter((p) => p.link).map((p) => p.text)

describe('links in notes', () => {
  it('finds http and https addresses, without the punctuation around them', () => {
    expect(links('See https://a.test/x?y=1#z, (http://b.test/p_(q)) and "HTTPS://C.test".')).toEqual(['https://a.test/x?y=1#z', 'http://b.test/p_(q)', 'HTTPS://C.test'])
    expect(links('https://a.test\nhttps://[::1]:8080/')).toEqual(['https://a.test', 'https://[::1]:8080/'])
  })
  it('leaves everything else alone', () => {
    for (const s of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://a.test', 'www.a.test', 'xhttps://a.test', 'https://', 'http://.', '']) expect(links(s), s).toEqual([])
  })
  it('ends a link at invisible and direction characters', () => {
    expect(links('https://good.test‮moc.live')).toEqual(['https://good.test'])
    expect(links('https://good​.test')).toEqual(['https://good'])
  })
  it('never changes the text', () => {
    for (const s of ['a  https://a.test.  b\n\n\t* _x_ https://b.test)', 'https://a.test', '', '\r\nhttp://x\r\n']) {
      expect(noteParts(s).map((p) => p.text).join('')).toBe(s)
    }
  })
})

describe('monospace notes', () => {
  const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
  const make = async (): Promise<{ db: kdbxweb.Kdbx; e: kdbxweb.KdbxEntry; g: kdbxweb.KdbxGroup }> => {
    const db = K.createDatabase('Test', 'pw', null, fastKdf)
    const g = K.addGroup(db, db.getDefaultGroup())
    const e = K.addEntry(db, g)
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), notes: 'n', notesMonospace: true })
    K.applyGroupDraft(g, { ...K.groupDraft(g), name: 'G', notesMonospace: true })
    return { db, e, g }
  }
  const both = (db: kdbxweb.Kdbx): boolean[] => {
    const g = [...db.getDefaultGroup().allGroups()].find((x) => x.name === 'G')!
    return [notesMonospace(g), notesMonospace(g.entries[0])]
  }

  it('survives saving and reopening', async () => {
    const { db } = await make()
    expect(both(await K.openDatabase(await K.saveDatabase(db), 'pw'))).toEqual([true, true])
  })
  it('survives duplicating, pasting elsewhere and exporting', async () => {
    const { db, e, g } = await make()
    expect(notesMonospace(K.duplicateItem(e)!)).toBe(true)
    const copy = K.duplicateItem(g) as kdbxweb.KdbxGroup
    expect([notesMonospace(copy), notesMonospace(copy.entries[0])]).toEqual([true, true])
    const other = K.createDatabase('Other', 'x', null, fastKdf)
    expect(notesMonospace(K.importItem(other, db, e, other.getDefaultGroup()))).toBe(true)
    K.importItem(other, db, g, other.getDefaultGroup())
    expect(both(other)).toEqual([true, true])
    expect(notesMonospace(K.exportGroup(db, g, 'x', null, fastKdf).getDefaultGroup().entries[0])).toBe(true)
  })
  it('survives merging', async () => {
    const { db } = await make()
    const file = await K.saveDatabase(db)
    const a = await K.openDatabase(file, 'pw')
    const b = await K.openDatabase(file, 'pw')
    for (const i of b.getDefaultGroup().allGroupsAndEntries()) {
      i.customData = undefined
      i.times.lastModTime = new Date(Date.now() + 5000)
    }
    await K.mergeFromDisk(a, await K.saveDatabase(b))
    expect(both(a)).toEqual([false, false])
    for (const i of b.getDefaultGroup().allGroupsAndEntries()) {
      i.customData = new Map([['KeeStore_NotesMonospace', { value: 'true' }]])
      i.times.lastModTime = new Date(Date.now() + 9000)
    }
    await K.mergeFromDisk(a, await K.saveDatabase(b))
    expect(both(a)).toEqual([true, true])
  })
  it('belongs to each version, and is removed when off', async () => {
    const { db, e } = await make()
    e.customData!.set('BrowserHideEntry', { value: 'true' })
    expect(K.entryDraft(e.history[0]).notesMonospace).toBe(false)
    K.restoreHistory(db, e, 0)
    expect([...e.customData!.keys()]).toEqual(['BrowserHideEntry'])
    K.restoreHistory(db, e, 1)
    expect(notesMonospace(e)).toBe(true)
    e.customData!.delete('BrowserHideEntry')
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), notesMonospace: false })
    expect(e.customData).toBeUndefined()
  })
})
