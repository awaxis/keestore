import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addEntry, addGroup, applyEntryDraft, createDatabase, entryDraft, exportGroup, fieldText, mergeFromDisk, openDatabase, restoreHistory, saveDatabase } from '../src/renderer/src/kdbx/database'

const KEY = 'BrowserHideEntry'
type Item = kdbxweb.KdbxEntry | kdbxweb.KdbxGroup
const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const set = (i: Item, value: string | null): void => {
  i.customData = value === null ? undefined : new Map([[KEY, { value }]])
}
const get = (i: Item | undefined): string | undefined => i?.customData?.get(KEY)?.value
const entry = (db: kdbxweb.Kdbx, title: string): kdbxweb.KdbxEntry => [...db.getDefaultGroup().allEntries()].find((e) => fieldText(e, 'Title') === title)!
const group = (db: kdbxweb.Kdbx, name: string): kdbxweb.KdbxGroup => [...db.getDefaultGroup().allGroups()].find((g) => g.name === name)!
const later = (i: Item, seconds: number): void => {
  i.times.lastModTime = new Date((Math.floor(Date.now() / 1000) + seconds) * 1000)
}
async function edit(db: kdbxweb.Kdbx, title: string, value: string | null, seconds: number): Promise<void> {
  const e = entry(db, title)
  await applyEntryDraft(db, e, { ...entryDraft(e), username: `at ${seconds}` })
  set(e, value)
  later(e, seconds)
}
async function copies(): Promise<[kdbxweb.Kdbx, kdbxweb.Kdbx]> {
  const base = createDatabase('Shared', 'pw', null, fastKdf)
  for (const title of ['A', 'B', 'C']) {
    const e = addEntry(base, base.getDefaultGroup())
    e.fields.set('Title', title)
    set(e, 'old')
  }
  const g = addGroup(base, base.getDefaultGroup())
  g.name = 'G'
  set(g, 'old')
  base.header.versionMinor = 1 // KDBX 4.1 has group tags and the quality check.
  const file = await saveDatabase(base)
  return [await openDatabase(file, 'pw'), await openDatabase(file, 'pw')]
}

describe('custom data of entries and groups', () => {
  it('follows the version that wins a merge, and survives saving', async () => {
    const [here, there] = await copies()
    await edit(there, 'A', 'there', 5)
    await edit(here, 'B', 'here', 5)
    await edit(here, 'C', 'here', 5)
    await edit(there, 'C', null, 9)
    set(group(there, 'G'), 'there')
    later(group(there, 'G'), 5)
    await mergeFromDisk(here, await saveDatabase(there))
    const read = (db: kdbxweb.Kdbx): unknown => [...['A', 'B', 'C'].map((t) => get(entry(db, t))), get(group(db, 'G'))]
    expect(read(here)).toEqual(['there', 'here', undefined, 'there'])
    expect(read(await openDatabase(await saveDatabase(here), 'pw'))).toEqual(['there', 'here', undefined, 'there'])
    // What lost is in the history, with its data.
    expect(entry(here, 'A').history.map(get)).toContain('old')
    expect(entry(here, 'C').history.map(get)).toContain('here')
  })

  it('comes with what was created elsewhere', async () => {
    const [here, there] = await copies()
    const e = addEntry(there, there.getDefaultGroup())
    e.fields.set('Title', 'New')
    e.qualityCheck = false
    set(e, 'there')
    const g = addGroup(there, there.getDefaultGroup())
    g.name = 'New group'
    g.tags = ['tag']
    set(g, 'there')
    await edit(there, 'New', 'newer', 5)
    await mergeFromDisk(here, await saveDatabase(there))
    expect([get(entry(here, 'New')), entry(here, 'New').history.map(get), entry(here, 'New').qualityCheck]).toEqual(['newer', ['there'], false])
    expect([get(group(here, 'New group')), group(here, 'New group').tags]).toEqual(['there', ['tag']])
  })

  it('is not shared between the two databases', async () => {
    const [here, there] = await copies()
    await edit(there, 'A', 'there', 5)
    await mergeFromDisk(here, await saveDatabase(there))
    const version = entry(here, 'A').history[0]
    entry(here, 'A').customData!.set(KEY, { value: 'changed' })
    expect(get(version)).toBe('old')
  })

  it('is in the history, also when exported, but restoring leaves the browser settings alone', async () => {
    const [db] = await copies()
    await edit(db, 'A', 'new', 5)
    const e = entry(db, 'A')
    expect(e.history.map(get)).toEqual(['old'])
    expect(entry(exportGroup(db, db.getDefaultGroup(), 'x', null, fastKdf), 'A').history.map(get)).toEqual(['old'])
    restoreHistory(db, e, 0)
    expect(get(e)).toBe('new')
    expect(e.history.map(get)).toEqual(['old', 'new'])
  })
})
