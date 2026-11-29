import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { addConnection, browserConnections, removeConnection } from '../src/renderer/src/kdbx/browser'
import { allTags, defaultSearchOptions as defaults, pinnedSearches, pinSearch, searchEntries, unpinSearch } from '../src/renderer/src/kdbx/search'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const bytes = (s: string): ArrayBuffer => new TextEncoder().encode(s).buffer as ArrayBuffer
const create = (): K.Kdbx => K.createDatabase('T', 'pw', null, kdf)

describe('recycle bin created when needed', () => {
  it('creates the bin at the first deletion, and it survives a save', async () => {
    const db = create()
    K.applyDatabaseSettings(db, { ...K.databaseSettings(db), recycleBinGroup: null })
    const e = K.addEntry(db, db.getDefaultGroup())
    expect(K.deletesPermanently(db, e)).toBe(false)
    K.removeItem(db, e)
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    const found = K.findEntry(back, e.uuid.id)!
    expect(K.isInside(found, K.recycleBin(back))).toBe(true)
    K.removeItem(back, found)
    expect(K.findEntry(back, e.uuid.id)).toBeUndefined()
  })
  it('deletes permanently when the bin is off', () => {
    const db = create()
    K.applyDatabaseSettings(db, { ...K.databaseSettings(db), recycleBinEnabled: false })
    const e = K.addEntry(db, db.getDefaultGroup())
    expect(K.deletesPermanently(db, e)).toBe(true)
    K.removeItem(db, e)
    expect(K.findEntry(db, e.uuid.id)).toBeUndefined()
  })
})

it('replaces an attachment by another of the same name, keeping the old one in the history', async () => {
  const db = create()
  const e = K.addEntry(db, db.getDefaultGroup())
  const put = (s: string): Promise<void> => K.applyEntryDraft(db, e, { ...K.entryDraft(e), attachments: [{ name: 'a', data: bytes(s) }] })
  await put('old')
  await put('new')
  const back = K.findEntry(await K.openDatabase(await K.saveDatabase(db), 'pw'), e.uuid.id)!
  const text = (x: K.Entry): string => new TextDecoder().decode(K.attachmentData(x, 'a')!)
  expect(text(back)).toBe('new')
  expect(text(back.history.at(-1)!)).toBe('old')
})

it('honors "Include in search", inherited, unless the group is searched on purpose', () => {
  const db = create()
  const g = K.addGroup(db, db.getDefaultGroup())
  const sub = K.addGroup(db, g)
  const e = K.addEntry(db, sub)
  e.fields.set('Title', 'zebra')
  e.tags = ['t']
  const find = (): number => searchEntries(db, 'zebra').length
  expect(find()).toBe(1)
  g.enableSearching = false
  expect(find()).toBe(0)
  expect(allTags(db)).toEqual([])
  expect(searchEntries(db, 'zebra', { ...defaults, groupOnly: true }, g)).toEqual([e])
  expect(searchEntries(db, 'zebra', { ...defaults, groupOnly: true }, db.getDefaultGroup())).toEqual([])
  sub.enableSearching = true
  expect(find()).toBe(1)
})

it('copies group properties between databases, and keeps an export searchable', () => {
  const src = create()
  const g = K.addGroup(src, src.getDefaultGroup())
  K.applyGroupDraft(g, { ...K.groupDraft(g), expires: true, expiryTime: new Date(5000), enableAutoType: false, defaultAutoTypeSeq: '{TAB}', enableSearching: false })
  g.customData = new Map([['k', { value: 'v' }]])
  const to = create()
  const pasted = K.importItem(to, src, g, to.getDefaultGroup())
  const root = K.exportGroup(src, g, 'x', null, kdf).getDefaultGroup()
  for (const c of [pasted, root]) {
    expect([c.times.expires, c.times.expiryTime?.getTime(), c.enableAutoType, c.defaultAutoTypeSeq, c.customData?.get('k')?.value]).toEqual([true, 5000, false, '{TAB}', 'v'])
  }
  expect(pasted.enableSearching).toBe(false)
  expect(root.enableSearching).toBe(null)
})

describe('merging custom data', () => {
  const connect = (db: K.Kdbx, id: string, key = id): void => addConnection(db, id, key)
  const ids = (db: K.Kdbx): string[] => browserConnections(db).map((c) => `${c.id}=${c.key}`)
  /** Two computers with the same file, holding connections a and b. */
  async function pair(): Promise<[K.Kdbx, K.Kdbx]> {
    const db = create()
    connect(db, 'a')
    connect(db, 'b')
    const file = await K.saveDatabase(db)
    return [await K.openDatabase(file, 'pw'), await K.openDatabase(file, 'pw')]
  }
  it('keeps removals and additions of both sides', async () => {
    const [here, there] = await pair()
    removeConnection(here, 'a')
    connect(here, 'c')
    removeConnection(there, 'b')
    connect(there, 'd')
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(ids(here)).toEqual(['c=c', 'd=d'])
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(ids(here)).toEqual(['c=c', 'd=d'])
  })
  it('keeps a browser connected again elsewhere, and takes a changed key', async () => {
    const [here, there] = await pair()
    removeConnection(here, 'a')
    connect(there, 'a', 'new')
    connect(there, 'b', 'new')
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(ids(here)).toEqual(['a=new', 'b=new'])
  })
  it('compares with the file last written, and not with one that failed to be', async () => {
    const [here, there] = await pair()
    connect(here, 'c')
    await K.saveDatabase(here) // the write fails: the file doesn't have c
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(ids(here)).toEqual(['a=a', 'b=b', 'c=c'])
    const file = await K.saveDatabase(here)
    connect(here, 'late') // while the file was being written
    K.markSaved(here)
    const other = await K.openDatabase(file, 'pw')
    removeConnection(other, 'c')
    await K.mergeFromDisk(here, await K.saveDatabase(other))
    expect(ids(here)).toEqual(['a=a', 'b=b', 'late=late'])
  })
  it('merges pinned searches one by one', async () => {
    const db = create()
    pinSearch(db, 'old', defaults)
    pinSearch(db, 'both', defaults)
    const file = await K.saveDatabase(db)
    const here = await K.openDatabase(file, 'pw')
    const there = await K.openDatabase(file, 'pw')
    unpinSearch(here, 'old')
    pinSearch(here, 'mine', defaults)
    pinSearch(there, 'theirs', defaults)
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(pinnedSearches(here).map((p) => p.query)).toEqual(['both', 'mine', 'theirs'])
  })
  it('lets the last pinned search go', async () => {
    const db = create()
    pinSearch(db, 'x', defaults)
    const file = await K.saveDatabase(db)
    const here = await K.openDatabase(file, 'pw')
    unpinSearch(here, 'x')
    await K.mergeFromDisk(here, file)
    expect(pinnedSearches(here)).toEqual([])
  })
})
