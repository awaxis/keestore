import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import type { EngineReply, ShareBuilt } from '../src/shared/engine'
import { checkRequest } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { addCustomIcon, addEntry, addGroup, createDatabase, fieldText, openDatabase, recycleBin, removeItem, saveDatabase, type Group, type Kdbx } from '../src/renderer/src/kdbx/database'
import { mergeWithCustomData, customDataRead } from '../src/renderer/src/kdbx/customData'
import { setNotesMonospace, notesMonospace } from '../src/renderer/src/kdbx/notes'
import { PK } from '../src/renderer/src/kdbx/passkey'
import { ENTRY_SETTINGS } from '../src/renderer/src/kdbx/browserAccess'
import { SHARE_EXCLUDE, applyShareExclude, effectiveExclude, groupShareExcludeOf, inheritedExclude, prunedExclude, setGroupShareExclude, setShareExclude, shareExcludeOf } from '../src/renderer/src/kdbx/shareExclude'
import { SHARES_KEY, addShare, buildShare, isShare, mergeShares, readShares, removeShare, setShareStatuses, shareIdsToCheck, shareLinkOf, shareRecord, sharesOf } from '../src/renderer/src/kdbx/share'
import { entryRow, groupViews } from '../src/renderer/src/engine/views'
import { LINK_KEY_BYTES, SHARE_EXCLUDE_TOTP, SHARE_NEVER_EXPIRES, base64url, formatShareKey, fromBase64url, isShareLocation, neverExpires, parseShareAddress, parseShareKey, parseShareLink, shareAddress, shareIdOf, shareKeyCheck, shareLink, shareLocation, withKey, type ShareRecord } from '../src/shared/share'

const fastKdf = { memoryMiB: 1, iterations: 1, parallelism: 1 }
const p = (s: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(s)
const KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 7 + 1)
const ICON = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer

async function source(): Promise<{ db: Kdbx; ids: Record<string, string> }> {
  const db = createDatabase('Home', 'master', null, fastKdf)
  const root = db.getDefaultGroup()
  const team = addGroup(db, root)
  team.name = 'Team'
  const sub = addGroup(db, team)
  sub.name = 'Servers'
  const icon = addCustomIcon(db, ICON, 'icon')

  const a = addEntry(db, team)
  a.fields.set('Title', 'Mailbox')
  a.fields.set('UserName', 'sam')
  a.fields.set('Password', p('pw-1'))
  a.fields.set('otp', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP')
  a.fields.set(PK.PRIVATE_KEY, p('-----BEGIN PRIVATE KEY-----x'))
  a.fields.set(PK.CREDENTIAL_ID, 'cred')
  a.autoType.items.push({ window: 'Mail*', keystrokeSequence: '{PASSWORD}{ENTER}' })
  a.autoType.defaultSequence = '{USERNAME}'
  a.customData = new Map([[ENTRY_SETTINGS, { value: '{"Allow":["mail.example.com"]}' }]])
  setNotesMonospace(a, true)
  a.customIcon = new kdbxweb.KdbxUuid(icon)
  a.binaries.set('note.txt', await db.createBinary(new TextEncoder().encode('attached').buffer as ArrayBuffer))
  a.pushHistory()
  a.fields.set('Password', p('pw-2'))

  const b = addEntry(db, sub)
  b.fields.set('Title', 'Router')
  b.fields.set('Password', p('router-pw'))

  const c = addEntry(db, root)
  c.fields.set('Title', 'Bank')

  const gone = addEntry(db, team)
  gone.fields.set('Title', 'Deleted')
  removeItem(db, gone)

  return { db, ids: { root: root.uuid.id, team: team.uuid.id, sub: sub.uuid.id, a: a.uuid.id, b: b.uuid.id, c: c.uuid.id, gone: gone.uuid.id } }
}

const entriesOf = (g: Group): kdbxweb.KdbxEntry[] => [...g.entries, ...g.groups.flatMap(entriesOf)]
const byTitle = (db: Kdbx, title: string): kdbxweb.KdbxEntry | undefined => entriesOf(db.getDefaultGroup()).find((e) => fieldText(e, 'Title') === title)

async function reopen(db: Kdbx, password = ''): Promise<Kdbx> {
  return openDatabase(await saveDatabase(db), password, KEY.slice().buffer)
}

describe('share links', () => {
  it('round-trips a link and its key', () => {
    const link = shareLink('https://share.keestore.app/', 'abcdefghijklmnopqrstuv', KEY)
    expect(link).toBe(`https://share.keestore.app/s/abcdefghijklmnopqrstuv#${base64url(KEY)}`)
    const parsed = parseShareLink(`  "${link}"  `)!
    expect(parsed.service).toBe('https://share.keestore.app')
    expect(parsed.id).toBe('abcdefghijklmnopqrstuv')
    expect([...parsed.key]).toEqual([...KEY])
    expect([...fromBase64url(base64url(KEY))]).toEqual([...KEY])
  })

  it('refuses what is not a share link', () => {
    const key = base64url(KEY)
    for (const bad of [
      'not a link',
      `ftp://share.keestore.app/s/abcdefghijklmnopqrstuv#${key}`,
      `http://share.keestore.app/s/abcdefghijklmnopqrstuv#${key}`,
      `https://share.keestore.app/s/abcdefghijklmnopqrstuv`,
      `https://share.keestore.app/s/abcdefghijklmnopqrstuv#${key.slice(1)}`,
      `https://share.keestore.app/s/short#${key}`,
      `https://share.keestore.app/x/abcdefghijklmnopqrstuv#${key}`,
      `https://share.keestore.app/s/abcdefghijklmnopqrstuv?x=1#${key}`,
      `https://user:pw@share.keestore.app/s/abcdefghijklmnopqrstuv#${key}`
    ])
      expect(parseShareLink(bad)).toBeNull()
    // A local service, for tests.
    expect(parseShareLink(`http://127.0.0.1:8123/s/abcdefghijklmnopqrstuv#${key}`)?.service).toBe('http://127.0.0.1:8123')
  })

  it('names share locations', () => {
    const l = shareLocation('abcdefghijklmnopqrstuv')
    expect(isShareLocation(l)).toBe(true)
    expect(isShareLocation('/Users/x/db.kdbx')).toBe(false)
    expect(isShareLocation(null)).toBe(false)
    expect(shareIdOf(l)).toBe('abcdefghijklmnopqrstuv')
  })
})

describe('the key sent separately (CR-082)', () => {
  const ID = 'abcdefghijklmnopqrstuv'
  it('gives the link without its key, and reads it back with or without one', () => {
    const address = shareAddress('https://share.keestore.app/', ID)
    expect(address).toBe(`https://share.keestore.app/s/${ID}`)
    expect(parseShareAddress(address)).toEqual({ service: 'https://share.keestore.app', id: ID, key: null })
    expect([...parseShareAddress(shareLink('https://share.keestore.app', ID, KEY))!.key!]).toEqual([...KEY])
    // A key of the wrong size is no address either; a link with the key keeps parsing as before.
    expect(parseShareAddress(`${address}#short`)).toBeNull()
    expect(parseShareLink(address)).toBeNull()
    expect(withKey(` ${address} `, KEY)).toBe(shareLink('https://share.keestore.app', ID, KEY))
    expect(withKey(`${address}#old`, KEY)).toBe(shareLink('https://share.keestore.app', ID, KEY))
  })

  const KEY20 = KEY.slice(0, LINK_KEY_BYTES)

  it('makes keys of 160 bits, shown in 8 groups of 4 that read back, forgiving case, spaces, dashes and look-alikes', () => {
    expect(LINK_KEY_BYTES).toBe(20)
    const shown = formatShareKey(KEY20)
    expect(shown).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/)
    for (const typed of [shown, shown.toLowerCase(), shown.replaceAll('-', ' '), shown.replaceAll('-', ''), ` ${shown.replaceAll('0', 'O').replaceAll('1', 'l')} `]) expect([...parseShareKey(typed)!]).toEqual([...KEY20])
    // The key as a link carries it (27 characters), or the whole link, works too.
    expect(base64url(KEY20)).toHaveLength(27)
    expect([...parseShareKey(base64url(KEY20))!]).toEqual([...KEY20])
    expect([...parseShareKey(shareLink('https://share.keestore.app', ID, KEY20))!]).toEqual([...KEY20])
    expect([...parseShareAddress(shareLink('https://share.keestore.app', ID, KEY20))!.key!]).toEqual([...KEY20])
    const random = crypto.getRandomValues(new Uint8Array(LINK_KEY_BYTES))
    expect([...parseShareKey(formatShareKey(random))!]).toEqual([...random])
  })

  it('still reads the 256-bit keys of the links made before: 13 groups of 4, 43 characters in a link', () => {
    const shown = formatShareKey(KEY)
    expect(shown).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){12}[0-9A-HJKMNP-TV-Z]{4}$/)
    expect([...parseShareKey(shown.toLowerCase())!]).toEqual([...KEY])
    expect([...parseShareKey(base64url(KEY))!]).toEqual([...KEY])
    expect([...parseShareLink(shareLink('https://share.keestore.app', ID, KEY))!.key]).toEqual([...KEY])
  })

  it('refuses what isn’t a key: another size, a letter not in the alphabet, stray last bits', () => {
    const shown = formatShareKey(KEY20).replaceAll('-', '')
    const old = formatShareKey(KEY).replaceAll('-', '')
    for (const bad of ['', shown.slice(1), shown + '0', shown.slice(0, -1) + 'U', old.slice(0, -1) + '1', 'not a key', shareAddress('https://share.keestore.app', ID), base64url(KEY.slice(0, 16)), formatShareKey(KEY.slice(0, 16))]) expect(parseShareKey(bad)).toBeNull()
    expect(parseShareAddress(`https://share.keestore.app/s/${ID}#${base64url(KEY.slice(0, 24))}`)).toBeNull()
  })

  it('makes a key check that is stable, differs per key, and isn’t the key', async () => {
    const check = await shareKeyCheck(KEY)
    expect(check).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(await shareKeyCheck(KEY.slice())).toBe(check)
    const other = KEY.slice()
    other[0] ^= 1
    expect(await shareKeyCheck(other)).not.toBe(check)
    expect(check).not.toBe(base64url(KEY))
  })
})

describe('share database', () => {
  it('shares a group with its subgroups, without the sender’s own data', async () => {
    const { db, ids } = await source()
    const team = db.getDefaultGroup().groups.find((g) => g.uuid.id === ids.team)!
    const built = buildShare(db, [team], { title: 'Team', attachments: false }, KEY.slice().buffer, '')
    expect(built.entries).toBe(2)
    const out = await reopen(built.db)
    expect(isShare(out)).toBe(true)
    const root = out.getDefaultGroup()
    expect(root.name).toBe('Team')
    expect(out.meta.name).toBe('Team')
    expect(root.groups.map((g) => g.name)).toEqual(['Servers'])
    expect(recycleBin(out)).toBeUndefined()
    expect(out.meta.recycleBinEnabled).toBe(false)
    const a = byTitle(out, 'Mailbox')!
    expect(a.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue)
    expect(fieldText(a, 'Password')).toBe('pw-2')
    expect(fieldText(a, 'otp')).toContain('JBSWY3DPEHPK3PXP')
    expect(a.history).toHaveLength(0)
    expect(a.autoType.items).toHaveLength(0)
    expect(a.autoType.defaultSequence).toBeUndefined()
    expect([...a.fields.keys()].some((k) => k.startsWith('KPEX_PASSKEY_'))).toBe(false)
    expect(a.customData?.has(ENTRY_SETTINGS)).toBeFalsy()
    expect(notesMonospace(a)).toBe(true)
    expect(a.binaries.size).toBe(0)
    // The custom icon goes with the entry.
    expect(a.customIcon && out.meta.customIcons.has(a.customIcon.id)).toBe(true)
    expect(byTitle(out, 'Router')).toBeTruthy()
    expect(byTitle(out, 'Bank')).toBeUndefined()
    expect(byTitle(out, 'Deleted')).toBeUndefined()
    // The source is unchanged.
    expect(db.getDefaultGroup().groups.find((g) => g.uuid.id === ids.team)!.entries.find((e) => e.uuid.id === ids.a)!.history).toHaveLength(1)
  })

  it('shares the root group without the recycle bin', async () => {
    const { db } = await source()
    const built = buildShare(db, [db.getDefaultGroup()], { title: 'Home', attachments: false }, KEY.slice().buffer, '')
    const out = await reopen(built.db)
    expect(out.getDefaultGroup().groups.map((g) => g.name)).toEqual(['Team'])
    expect(byTitle(out, 'Deleted')).toBeUndefined()
    expect(built.entries).toBe(3)
  })

  it('shares selected entries, attachments only when asked, and leaves out those in the recycle bin', async () => {
    const { db, ids } = await source()
    const find = (id: string): kdbxweb.KdbxEntry => entriesOf(db.getDefaultGroup()).find((e) => e.uuid.id === id) ?? recycleBin(db)!.entries.find((e) => e.uuid.id === id)!
    const built = buildShare(db, [find(ids.a), find(ids.c), find(ids.gone)], { title: '2 entries', attachments: true }, KEY.slice().buffer, '')
    expect(built.entries).toBe(2)
    const out = await reopen(built.db)
    expect(out.getDefaultGroup().name).toBe('2 entries')
    expect(out.getDefaultGroup().entries.map((e) => fieldText(e, 'Title'))).toEqual(['Mailbox', 'Bank'])
    expect(byTitle(out, 'Mailbox')!.binaries.has('note.txt')).toBe(true)
  })

  it('needs the link key, and the share password when there is one', async () => {
    const { db } = await source()
    const plain = await saveDatabase(buildShare(db, [db.getDefaultGroup()], { title: 'x', attachments: false }, KEY.slice().buffer, '').db)
    await expect(openDatabase(plain, '', null)).rejects.toThrow()
    await expect(openDatabase(plain, '', new Uint8Array(32).buffer)).rejects.toThrow()
    expect((await openDatabase(plain, '', KEY.slice().buffer)).meta.name).toBe('x')

    const locked = buildShare(db, [db.getDefaultGroup()], { title: 'y', attachments: false }, KEY.slice().buffer, 'share-pw')
    // A share password gets the usual KDF strength.
    expect(Number(locked.db.header.kdfParameters!.get('M'))).toBeGreaterThan(1024 * 1024)
    const data = await saveDatabase(locked.db)
    await expect(openDatabase(data, '', KEY.slice().buffer)).rejects.toThrow()
    expect((await openDatabase(data, 'share-pw', KEY.slice().buffer)).meta.name).toBe('y')
  })
})

const record = (id: string, over: Partial<ShareRecord> = {}): ShareRecord => ({
  id,
  service: 'https://share.keestore.app',
  token: `token-${id}`,
  created: '2026-12-22T10:00:00.000Z',
  expires: '2099-01-01T00:00:00.000Z',
  views: 5,
  kind: 'entry',
  items: ['e1'],
  title: 'Mailbox',
  ...over
})

describe('fields excluded from share (CR-077)', () => {
  async function excluding(): Promise<{ db: Kdbx; ids: Record<string, string>; a: kdbxweb.KdbxEntry; b: kdbxweb.KdbxEntry }> {
    const { db, ids } = await source()
    const all = entriesOf(db.getDefaultGroup())
    const a = all.find((e) => e.uuid.id === ids.a)!
    const b = all.find((e) => e.uuid.id === ids.b)!
    a.fields.set('URL', 'https://mail.example.com')
    a.fields.set('KP2A_URL_1', 'https://webmail.example.com')
    a.fields.set('Notes', 'private note')
    a.fields.set('PIN', p('1234'))
    a.fields.set('Kept', 'shown')
    return { db, ids, a, b }
  }

  it('keeps them in the entry\'s custom data by name, without the ones it no longer has', async () => {
    const { a } = await excluding()
    expect(shareExcludeOf(a)).toEqual({ fields: [], files: [] })
    setShareExclude(a, { fields: ['Password', 'PIN', 'Gone', SHARE_EXCLUDE_TOTP, 'Title'], files: ['note.txt', 'other.bin'] })
    expect(shareExcludeOf(a)).toEqual({ fields: ['Password', 'PIN', SHARE_EXCLUDE_TOTP], files: ['note.txt'] })
    expect(JSON.parse(a.customData!.get(SHARE_EXCLUDE)!.value!)).toEqual({ fields: ['Password', 'PIN', SHARE_EXCLUDE_TOTP], files: ['note.txt'] })
    // Nothing excluded: no custom data left for it.
    setShareExclude(a, { fields: [], files: [] })
    expect(a.customData?.has(SHARE_EXCLUDE) ?? false).toBe(false)
    a.customData = new Map([[SHARE_EXCLUDE, { value: 'not json' }]])
    expect(shareExcludeOf(a)).toEqual({ fields: [], files: [] })
    expect(prunedExclude(a, { fields: ['Notes', 'Notes', 'UserName'], files: [] })).toEqual({ fields: ['Notes', 'UserName'], files: [] })
  })

  it('leaves them out of a share, the title always in', async () => {
    const { db, a } = await excluding()
    setShareExclude(a, { fields: ['Password', 'URL', 'Notes', 'PIN', SHARE_EXCLUDE_TOTP, 'UserName'], files: ['note.txt'] })
    const out = await reopen(buildShare(db, [a], { title: 'Mailbox', attachments: true }, KEY.slice().buffer, '').db)
    const e = byTitle(out, 'Mailbox')!
    expect(fieldText(e, 'Title')).toBe('Mailbox')
    expect([fieldText(e, 'UserName'), fieldText(e, 'Password'), fieldText(e, 'URL'), fieldText(e, 'Notes')]).toEqual(['', '', '', ''])
    expect([...e.fields.keys()].filter((k) => !['Title', 'UserName', 'Password', 'URL', 'Notes'].includes(k))).toEqual(['Kept'])
    expect(e.binaries.size).toBe(0)
    // The exclusions themselves stay home.
    expect(e.customData?.has(SHARE_EXCLUDE) ?? false).toBe(false)
  })

  it('takes the ones chosen in the Share dialog for one entry, each entry\'s own in a group', async () => {
    const { db, ids, a, b } = await excluding()
    setShareExclude(a, { fields: ['Password'], files: [] })
    setShareExclude(b, { fields: ['Password'], files: [] })
    const one = await reopen(buildShare(db, [a], { title: 'Mailbox', attachments: true, exclude: { fields: ['PIN'], files: ['note.txt'] } }, KEY.slice().buffer, '').db)
    const e = byTitle(one, 'Mailbox')!
    expect(fieldText(e, 'Password')).toBe('pw-2')
    expect(e.fields.has('PIN')).toBe(false)
    expect(e.binaries.size).toBe(0)
    // The entry itself isn't changed.
    expect(shareExcludeOf(a)).toEqual({ fields: ['Password'], files: [] })
    const team = db.getDefaultGroup().groups.find((g) => g.uuid.id === ids.team)!
    const group = await reopen(buildShare(db, [team], { title: 'Team', attachments: true, exclude: { fields: [], files: [] } }, KEY.slice().buffer, '').db)
    expect(fieldText(byTitle(group, 'Mailbox')!, 'Password')).toBe('')
    expect(fieldText(byTitle(group, 'Router')!, 'Password')).toBe('')
  })

  it('empties standard fields and removes the others', () => {
    const e = new kdbxweb.KdbxEntry()
    e.fields.set('Title', 'T')
    e.fields.set('Password', p('x'))
    e.fields.set('TimeOtp-Secret-Base32', 'JBSW')
    applyShareExclude(e, { fields: ['Password', SHARE_EXCLUDE_TOTP, 'Title'], files: [] })
    expect(fieldText(e, 'Title')).toBe('T')
    expect(e.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue)
    expect(fieldText(e, 'Password')).toBe('')
    expect(e.fields.has('TimeOtp-Secret-Base32')).toBe(false)
  })
})

describe('shares that never expire (CR-077)', () => {
  it('are never taken as expired', () => {
    const db = createDatabase('Home', 'master', null, fastKdf)
    const entry = addEntry(db, db.getDefaultGroup())
    expect(neverExpires(SHARE_NEVER_EXPIRES)).toBe(true)
    expect(neverExpires('2027-01-01T00:00:00.000Z')).toBe(false)
    addShare(db, { ...record('NeverExpiringShare01'), expires: SHARE_NEVER_EXPIRES, views: 0, items: [entry.uuid.id] }, new Date('2030-01-01'))
    addShare(db, record('anotherShareId0001'), new Date('2030-01-01'))
    expect(sharesOf(db, 'entry', entry.uuid.id, new Date('2090-01-01')).map((s) => s.id)).toEqual(['NeverExpiringShare01'])
  })
})

describe('shares recorded in the database', () => {
  it('marks the shared entries and the shared group in the list and the tree', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const alone = addEntry(db, root)
    const other = addEntry(db, root)
    const team = addGroup(db, root)
    const sub = addGroup(db, team)
    const inSub = addEntry(db, sub)
    addShare(db, record('s1', { items: [alone.uuid.id] }))
    addShare(db, record('s2', { kind: 'group', items: [team.uuid.id] }))
    expect([alone, other, inSub].map((e) => entryRow(db, e).shared)).toEqual([true, false, true])
    const groups = new Map(groupViews(db).map((g) => [g.id, g.shared]))
    expect([groups.get(root.uuid.id), groups.get(team.uuid.id), groups.get(sub.uuid.id)]).toEqual([false, true, false])
    removeShare(db, 's2')
    expect(entryRow(db, inSub).shared).toBe(false)
  })

  it('finds the link to copy: the newest of its own, else a shared group\'s', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const team = addGroup(db, root)
    const sub = addGroup(db, team)
    const e = addEntry(db, sub)
    const other = addEntry(db, root)
    addShare(db, record('g', { kind: 'group', items: [team.uuid.id], link: 'https://s/g' }))
    expect(shareLinkOf(db, 'entry', e)).toBe('https://s/g')
    expect(shareLinkOf(db, 'group', sub)).toBe('https://s/g')
    expect(shareLinkOf(db, 'group', team)).toBe('https://s/g')
    expect(shareLinkOf(db, 'entry', other)).toBeNull()
    addShare(db, record('e1', { items: [e.uuid.id], link: 'https://s/e1', created: '2026-12-22T11:00:00.000Z' }))
    addShare(db, record('e2', { items: [e.uuid.id], link: 'https://s/e2', created: '2026-12-22T12:00:00.000Z' }))
    addShare(db, record('old', { items: [e.uuid.id], link: 'https://s/old', created: '2026-12-22T13:00:00.000Z', expires: '2026-12-22T14:00:00.000Z' }))
    expect(shareLinkOf(db, 'entry', e)).toBe('https://s/e2')
  })

  it('adds, lists without tokens, and revokes', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    addShare(db, record('s1'))
    addShare(db, record('s2', { created: '2026-12-22T11:00:00.000Z', items: ['e1', 'e2'] }))
    addShare(db, record('g1', { kind: 'group', items: ['g'] }))
    expect(sharesOf(db, 'entry', 'e1').map((s) => s.id)).toEqual(['s2', 's1'])
    expect(sharesOf(db, 'entry', 'e2').map((s) => s.id)).toEqual(['s2'])
    expect(sharesOf(db, 'group', 'g').map((s) => s.id)).toEqual(['g1'])
    expect(JSON.stringify(sharesOf(db, 'entry', 'e1'))).not.toContain('token')
    expect(shareRecord(db, 's1')?.token).toBe('token-s1')
    expect(removeShare(db, 's1')).toBe(true)
    expect(removeShare(db, 's1')).toBe(false)
    expect(readShares(db).map((r) => r.id)).toEqual(['s2', 'g1'])
    removeShare(db, 's2')
    removeShare(db, 'g1')
    expect(db.meta.customData.has(SHARES_KEY)).toBe(false)
  })

  it('treats a share the service says is gone as expired, and lists the views left of the others (CR-076)', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const e = addEntry(db, root)
    addShare(db, record('st-burned', { items: [e.uuid.id], link: 'https://s/burned', created: '2026-12-22T12:00:00.000Z' }))
    addShare(db, record('st-live', { items: [e.uuid.id], link: 'https://s/live' }))
    addShare(db, record('st-old', { items: [e.uuid.id], expires: '2026-12-01T00:00:00.000Z' }), new Date('2026-11-30T00:00:00.000Z'))
    // Only the live ones are asked about.
    expect(shareIdsToCheck(db).map((x) => x.id).sort()).toEqual(['st-burned', 'st-live'])
    // With what was shared, to show it from the stripe; never the token.
    expect(shareIdsToCheck(db).find((x) => x.id === 'st-live')).toEqual({ id: 'st-live', service: expect.any(String), title: expect.any(String), kind: 'entry', item: e.uuid.id })
    setShareStatuses([
      { id: 'st-burned', gone: true, viewsLeft: 0 },
      { id: 'st-live', gone: false, viewsLeft: 3 }
    ])
    expect(sharesOf(db, 'entry', e.uuid.id).map((s) => [s.id, s.viewsLeft])).toEqual([['st-live', 3]])
    expect(shareLinkOf(db, 'entry', e)).toBe('https://s/live')
    expect(shareIdsToCheck(db).map((x) => x.id)).toEqual(['st-live'])
    expect(entryRow(db, e).shared).toBe(true)
    setShareStatuses([{ id: 'st-live', gone: true, viewsLeft: 0 }])
    expect(entryRow(db, e).shared).toBe(false)
    expect(shareLinkOf(db, 'entry', e)).toBeNull()
    // Still in the file until the next share is made there, then dropped with the expired ones.
    expect(readShares(db)).toHaveLength(3)
    addShare(db, record('st-next', { items: [e.uuid.id] }))
    expect(readShares(db).map((r) => r.id)).toEqual(['st-next'])
  })

  it('forgets expired shares, and skips unreadable records', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    addShare(db, record('old', { expires: '2026-12-01T00:00:00.000Z' }), new Date('2026-11-30T00:00:00.000Z'))
    expect(sharesOf(db, 'entry', 'e1', new Date('2026-12-02T00:00:00.000Z'))).toEqual([])
    addShare(db, record('new'), new Date('2026-12-02T00:00:00.000Z'))
    expect(readShares(db).map((r) => r.id)).toEqual(['new'])
    db.meta.customData.set(SHARES_KEY, { value: JSON.stringify([{ id: 1 }, record('ok')]) })
    expect(readShares(db).map((r) => r.id)).toEqual(['ok'])
    db.meta.customData.set(SHARES_KEY, { value: 'not json' })
    expect(readShares(db)).toEqual([])
  })

  it('keeps the link to show it again; records without one still read', () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    const link = 'https://share.keestore.app/s/abcdefghijklmnop#' + 'k'.repeat(43)
    addShare(db, record('with', { link }))
    addShare(db, record('without'))
    expect(sharesOf(db, 'entry', 'e1').find((s) => s.id === 'with')?.link).toBe(link)
    expect(sharesOf(db, 'entry', 'e1').find((s) => s.id === 'without')?.link).toBeUndefined()
    db.meta.customData.set(SHARES_KEY, { value: JSON.stringify([record('bad', { link: 7 as unknown as string })]) })
    expect(readShares(db)).toEqual([])
  })

  it('merges share by share: added on either side kept, revoked on either side stays revoked', () => {
    const json = (...ids: string[]): string => JSON.stringify(ids.map((id) => record(id)))
    const ids = (v: string | undefined): string[] => (JSON.parse(v ?? '[]') as ShareRecord[]).map((r) => r.id)
    expect(ids(mergeShares(json('a'), json('a', 'b'), json('a', 'c')))).toEqual(['a', 'b', 'c'])
    expect(ids(mergeShares(json('a', 'b'), json('b'), json('a', 'b')))).toEqual(['b'])
    expect(mergeShares(json('a'), undefined, json('a'))).toBeUndefined()
    const same = json('a')
    expect(mergeShares(same, same, same)).toBe(same)
  })

  it('merges with the rest of the custom data when the file changed elsewhere', async () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    addShare(db, record('a'))
    const data = await saveDatabase(db)
    const mine = await openDatabase(data, 'pw')
    const theirs = await openDatabase(data, 'pw')
    addShare(mine, record('mine'))
    removeShare(theirs, 'a')
    addShare(theirs, record('theirs'))
    const remote = await openDatabase(await saveDatabase(theirs), 'pw')
    customDataRead(remote)
    mergeWithCustomData(mine, remote)
    expect(readShares(mine).map((r) => r.id).sort()).toEqual(['mine', 'theirs'])
  })
})

describe('vault engine: shares', () => {
  let seq = 0
  const ask = async <T>(vault: Vault, request: unknown, role: 'main' | 'window' = 'main'): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, role, role === 'window' ? 'w1' : null)) as EngineReply & { value?: T }

  async function opened(): Promise<{ vault: Vault; ids: Record<string, string> }> {
    const { db, ids } = await source()
    const vault = new Vault()
    const r = await ask(vault, { action: 'open', doc: 'd', data: await saveDatabase(db), password: 'master', keyFile: null, key: null, name: 'Home.kdbx', tree: null, keep: false }, 'window')
    expect(r.ok).toBe(true)
    return { vault, ids }
  }

  it('checks the share requests', () => {
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'entry', ids: ['a'], attachments: false, password: '', exclude: null })).not.toBeNull()
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'entry', ids: [], attachments: false, password: '', exclude: null })).toBeNull()
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'other', ids: ['a'], attachments: false, password: '', exclude: null })).toBeNull()
    // CR-077: the exclusions of one entry, or none; always given.
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'entry', ids: ['a'], attachments: false, password: '', exclude: { fields: ['Password'], files: [] } })).not.toBeNull()
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'entry', ids: ['a'], attachments: false, password: '' })).toBeNull()
    expect(checkRequest({ action: 'shareBuild', doc: 'd', kind: 'entry', ids: ['a'], attachments: false, password: '', exclude: { fields: [1], files: [] } })).toBeNull()
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: { ...record('abcdefghijklmnop'), extra: 1 } })).toBeNull()
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: record('abcdefghijklmnop') })).not.toBeNull()
    // CR-082: a share whose key went apart says so, to list it the same way.
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: { ...record('abcdefghijklmnop'), keySeparate: true } })).not.toBeNull()
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: { ...record('abcdefghijklmnop'), keySeparate: 'yes' } })).toBeNull()
    expect(checkRequest({ action: 'shares', doc: 'd', kind: 'group', id: 'g' })).not.toBeNull()
    expect(checkRequest({ action: 'shareIds', doc: 'd' })).not.toBeNull()
    expect(checkRequest({ action: 'shareStatus', statuses: [{ id: 'abcdefghijklmnop', gone: true, viewsLeft: 0 }] })).not.toBeNull()
    expect(checkRequest({ action: 'shareStatus', statuses: [{ id: 'abcdefghijklmnop', gone: 'yes', viewsLeft: 0 }] })).toBeNull()
    expect(checkRequest({ action: 'shareStatus', statuses: [{ id: 'abcdefghijklmnop', gone: false, viewsLeft: -1 }] })).toBeNull()
    // CR-083: a share's recipients, recorded and with their views.
    const recipients = [{ id: 'RecipientIdNumber0', email: 'sam@example.org' }]
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: { ...record('abcdefghijklmnop'), recipients } })).not.toBeNull()
    expect(checkRequest({ action: 'shareRecord', doc: 'd', record: { ...record('abcdefghijklmnop'), recipients: [{ id: 'x', email: 'a', token: 't' }] } })).toBeNull()
    expect(checkRequest({ action: 'shareStatus', statuses: [{ id: 'abcdefghijklmnop', gone: false, viewsLeft: 2, recipients: [{ ...recipients[0], viewsLeft: 1, revoked: false }] }] })).not.toBeNull()
    expect(checkRequest({ action: 'shareStatus', statuses: [{ id: 'abcdefghijklmnop', gone: false, viewsLeft: 2, recipients: [{ ...recipients[0], viewsLeft: 1 }] }] })).toBeNull()
  })

  it('lists a share’s recipients with their views (CR-083)', async () => {
    const db = createDatabase('x', 'pw', null, fastKdf)
    const entry = addEntry(db, db.getDefaultGroup())
    const id = entry.uuid.id
    addShare(db, { ...record('RecipientsShare00001'), items: [id], recipients: [{ id: 'RecipientIdNumber0', email: 'sam@example.org' }] })
    expect(readShares(db)[0].recipients).toEqual([{ id: 'RecipientIdNumber0', email: 'sam@example.org' }])
    setShareStatuses([{ id: 'RecipientsShare00001', gone: false, viewsLeft: 3, recipients: [{ id: 'RecipientIdNumber0', email: 'sam@example.org', viewsLeft: 2, revoked: false }] }])
    expect(sharesOf(db, 'entry', id)[0]).toMatchObject({ viewsLeft: 3, recipientStatus: [{ id: 'RecipientIdNumber0', viewsLeft: 2, revoked: false }] })
  })

  it('gives share ids and takes share statuses from the main process only (CR-076)', async () => {
    const { vault } = await opened()
    expect((await ask(vault, { action: 'shareIds', doc: 'd' }, 'window')).ok).toBe(false)
    expect((await ask(vault, { action: 'shareStatus', statuses: [] }, 'window')).ok).toBe(false)
    expect(await ask(vault, { action: 'shareIds', doc: 'd' })).toMatchObject({ ok: true, value: [] })
    expect(await ask(vault, { action: 'shareStatus', statuses: [] })).toMatchObject({ ok: true, value: true })
  })

  it('builds a share for the main process only, with a new key each time', async () => {
    const { vault, ids } = await opened()
    const request = { action: 'shareBuild', doc: 'd', kind: 'group', ids: [ids.team], attachments: false, password: '', exclude: null }
    expect(await ask(vault, request, 'window')).toMatchObject({ ok: false, error: 'bad-request' })
    const one = await ask<ShareBuilt>(vault, request)
    const two = await ask<ShareBuilt>(vault, request)
    expect(one.ok && two.ok).toBe(true)
    expect(one.value!.title).toBe('Team')
    expect(one.value!.entries).toBe(2)
    expect(new Uint8Array(one.value!.key)).toHaveLength(LINK_KEY_BYTES)
    expect(base64url(new Uint8Array(one.value!.key))).not.toBe(base64url(new Uint8Array(two.value!.key)))
    const out = await openDatabase(one.value!.data, '', one.value!.key)
    expect(out.getDefaultGroup().name).toBe('Team')
  })

  it('names a share of entries, and refuses one with only deleted entries', async () => {
    const { vault, ids } = await opened()
    const one = await ask<ShareBuilt>(vault, { action: 'shareBuild', doc: 'd', kind: 'entry', ids: [ids.a], attachments: false, password: '', exclude: null })
    expect(one.value!.title).toBe('Mailbox')
    const two = await ask<ShareBuilt>(vault, { action: 'shareBuild', doc: 'd', kind: 'entry', ids: [ids.a, ids.b], attachments: false, password: '', exclude: null })
    expect(two.value!.title).toBe('2 entries')
    expect(await ask(vault, { action: 'shareBuild', doc: 'd', kind: 'entry', ids: [ids.gone], attachments: false, password: '', exclude: null })).toMatchObject({ ok: false })
  })

  it('records, lists to the window without tokens, and forgets', async () => {
    const { vault, ids } = await opened()
    const rec = record('abcdefghijklmnop', { items: [ids.a], link: 'https://share.keestore.app/s/abcdefghijklmnop#' + 'k'.repeat(43) })
    expect(await ask(vault, { action: 'shareRecord', doc: 'd', record: rec }, 'window')).toMatchObject({ ok: false, error: 'bad-request' })
    expect((await ask(vault, { action: 'shareRecord', doc: 'd', record: rec })).ok).toBe(true)
    const listed = await ask<unknown[]>(vault, { action: 'shares', doc: 'd', kind: 'entry', id: ids.a }, 'window')
    expect(listed.value).toHaveLength(1)
    expect((listed.value as ShareRecord[])[0].link).toBe(rec.link)
    expect(await ask(vault, { action: 'shareRecord', doc: 'd', record: { ...rec, link: 'x'.repeat(600) } })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(JSON.stringify(listed)).not.toContain(rec.token)
    expect(await ask(vault, { action: 'shareToken', doc: 'd', id: rec.id }, 'window')).toMatchObject({ ok: false, error: 'bad-request' })
    expect((await ask<ShareRecord>(vault, { action: 'shareToken', doc: 'd', id: rec.id })).value?.token).toBe(rec.token)
    expect((await ask<boolean>(vault, { action: 'shareForget', doc: 'd', id: rec.id })).value).toBe(true)
    expect((await ask<unknown[]>(vault, { action: 'shares', doc: 'd', kind: 'entry', id: ids.a }, 'window')).value).toEqual([])
  })
})

describe('shares already said to be gone (CR-076)', () => {
  it('keeps short id texts, once each, the newest 500', async () => {
    const { sanitizeIdList } = await import('../src/shared/api')
    expect(sanitizeIdList('x')).toEqual([])
    expect(sanitizeIdList(['a', 'a', 3, '', 'x'.repeat(65), 'b'])).toEqual(['a', 'b'])
    const many = Array.from({ length: 600 }, (_, n) => `id${n}`)
    expect(sanitizeIdList(many)).toEqual(many.slice(100))
  })
})

describe('exclusions in an edit (CR-077)', () => {
  it('come with the draft, follow a renamed field, and go with a deleted one; an edit keeps history', async () => {
    const { applyEntryDraft, entryDraft } = await import('../src/renderer/src/kdbx/database')
    const db = createDatabase('Home', 'master', null, fastKdf)
    const e = addEntry(db, db.getDefaultGroup())
    e.fields.set('PIN', p('1'))
    e.fields.set('Code', 'c')
    setShareExclude(e, { fields: ['PIN', 'Code'], files: [] })
    const d = entryDraft(e)
    expect(d.shareExclude).toEqual({ fields: ['PIN', 'Code'], files: [] })
    const history = e.history.length
    // The window renames PIN to Pin (and its exclusion with it) and removes Code.
    await applyEntryDraft(db, e, { ...d, custom: d.custom.filter((f) => f.key !== 'Code').map((f) => (f.key === 'PIN' ? { ...f, key: 'Pin' } : f)), shareExclude: { fields: ['Pin', 'Code', 'Password'], files: [] } })
    expect(shareExcludeOf(e)).toEqual({ fields: ['Pin', 'Password'], files: [] })
    expect(e.history.length).toBe(history + 1)
    // A draft without exclusions leaves them as they are.
    const { shareExclude: _none, ...without } = entryDraft(e)
    await applyEntryDraft(db, e, without)
    expect(shareExcludeOf(e)).toEqual({ fields: ['Pin', 'Password'], files: [] })
  })
})

describe('exclusions at group level (CR-080)', () => {
  async function grouped() {
    const { db, ids } = await source()
    const root = db.getDefaultGroup()
    const team = root.groups.find((g) => g.uuid.id === ids.team)!
    const sub = team.groups.find((g) => g.uuid.id === ids.sub)!
    const a = byTitle(db, 'Mailbox')!
    const b = byTitle(db, 'Router')!
    a.fields.set('PIN', p('1234'))
    b.fields.set('PIN', p('9999'))
    b.fields.set('Recovery', p('rec'))
    b.fields.set('Notes', 'rack 3')
    return { db, ids, root, team, sub, a, b }
  }

  it('keeps field names in the group’s custom data, never attachments or the title', async () => {
    const { team } = await grouped()
    expect(groupShareExcludeOf(team)).toEqual([])
    setGroupShareExclude(team, ['PIN', 'PIN', 'Title', 'Password'])
    expect(groupShareExcludeOf(team)).toEqual(['PIN', 'Password'])
    expect(JSON.parse(team.customData!.get(SHARE_EXCLUDE)!.value!)).toEqual({ fields: ['PIN', 'Password'], files: [] })
    setGroupShareExclude(team, [])
    expect(team.customData?.has(SHARE_EXCLUDE) ?? false).toBe(false)
  })

  it('adds up down to every entry, root included, nearest group named first', async () => {
    const { root, team, sub, a, b } = await grouped()
    setGroupShareExclude(root, ['Notes'])
    setGroupShareExclude(team, ['PIN', 'Notes'])
    setGroupShareExclude(sub, ['Recovery'])
    expect(inheritedExclude(a)).toEqual([{ name: 'PIN', group: 'Team' }, { name: 'Notes', group: 'Team' }])
    expect(inheritedExclude(b)).toEqual([{ name: 'Recovery', group: 'Servers' }, { name: 'PIN', group: 'Team' }, { name: 'Notes', group: 'Team' }])
    // A group's own rules aren't inherited by itself: from its parent up.
    expect(inheritedExclude(sub).map((i) => i.name)).toEqual(['PIN', 'Notes'])
    expect(effectiveExclude({ fields: ['Password'], files: ['note.txt'] }, inheritedExclude(a))).toEqual({ fields: ['Password', 'PIN', 'Notes'], files: ['note.txt'] })
  })

  it('leaves the inherited fields out of a share of one entry, even when the Share dialog leaves them in', async () => {
    const { db, team, a } = await grouped()
    setGroupShareExclude(team, ['PIN', 'UserName'])
    // The dialog asked to exclude nothing: the group's rules still win.
    const out = await reopen(buildShare(db, [a], { title: 'Mailbox', attachments: true, exclude: { fields: [], files: [] } }, KEY.slice().buffer, '').db)
    const e = byTitle(out, 'Mailbox')!
    expect(e.fields.has('PIN')).toBe(false)
    expect(fieldText(e, 'UserName')).toBe('')
    expect(fieldText(e, 'Password')).toBe('pw-2')
    expect(e.binaries.size).toBe(1)
  })

  it('leaves them out of a group share too, with the rules of the groups above the shared one', async () => {
    const { db, root, sub, b } = await grouped()
    setGroupShareExclude(root, ['Recovery'])
    setGroupShareExclude(sub, ['Notes'])
    setShareExclude(b, { fields: ['PIN'], files: [] })
    const out = await reopen(buildShare(db, [sub], { title: 'Servers', attachments: false }, KEY.slice().buffer, '').db)
    const e = byTitle(out, 'Router')!
    expect([e.fields.has('PIN'), e.fields.has('Recovery'), fieldText(e, 'Notes'), fieldText(e, 'Password')]).toEqual([false, false, '', 'router-pw'])
    // The rules stay home.
    expect(out.getDefaultGroup().customData?.has(SHARE_EXCLUDE) ?? false).toBe(false)
  })

  it('takes the shared group’s own rules from the Share dialog, for this link only; the groups above’s stay', async () => {
    const { db, root, team, sub, a, b } = await grouped()
    setGroupShareExclude(root, ['Recovery'])
    setGroupShareExclude(team, ['PIN'])
    setGroupShareExclude(sub, ['Notes'])
    // Team shared: PIN let in, the password kept out; root's Recovery can't be let in, Servers' Notes stay out.
    const out = await reopen(buildShare(db, [team], { title: 'Team', attachments: false, exclude: { fields: ['Password', 'Recovery'], files: [] } }, KEY.slice().buffer, '').db)
    const ea = byTitle(out, 'Mailbox')!
    const eb = byTitle(out, 'Router')!
    expect([fieldText(ea, 'PIN'), fieldText(ea, 'Password')]).toEqual(['1234', ''])
    expect([fieldText(eb, 'PIN'), eb.fields.has('Recovery'), fieldText(eb, 'Notes'), fieldText(eb, 'Password')]).toEqual(['9999', false, '', ''])
    // Without the dialog's say: the group's own rules.
    const plain = await reopen(buildShare(db, [team], { title: 'Team', attachments: false }, KEY.slice().buffer, '').db)
    expect(byTitle(plain, 'Mailbox')!.fields.has('PIN')).toBe(false)
    // The group isn't changed.
    expect(groupShareExcludeOf(team)).toEqual(['PIN'])
    expect(inheritedExclude(a, { group: team, fields: ['Title', 'URL'] }).map((i) => i.name)).toEqual(['URL', 'Recovery'])
    void b
  })

  it('come with the group draft, are checked by the engine, saved, and shown in the views', async () => {
    const { applyGroupDraft, groupDraft } = await import('../src/renderer/src/kdbx/database')
    const { entryView, groupDetails } = await import('../src/renderer/src/engine/views')
    const { db, team, sub, a } = await grouped()
    const d = groupDraft(team)
    expect(d.shareExclude).toEqual([])
    applyGroupDraft(team, { ...d, shareExclude: ['PIN'] })
    expect(groupShareExcludeOf(team)).toEqual(['PIN'])
    // An older window's draft without them leaves them as they are.
    const { shareExclude: _none, ...without } = groupDraft(team)
    applyGroupDraft(team, without)
    expect(groupShareExcludeOf(team)).toEqual(['PIN'])
    expect(checkRequest({ action: 'commitGroup', doc: 'd', id: team.uuid.id, draft: groupDraft(team) })).not.toBeNull()
    expect(checkRequest({ action: 'commitGroup', doc: 'd', id: team.uuid.id, draft: { ...groupDraft(team), shareExclude: [3] } })).toBeNull()
    const saved = await openDatabase(await saveDatabase(db), 'master', null)
    const team2 = saved.getDefaultGroup().groups.find((g) => g.uuid.id === team.uuid.id)!
    expect(groupShareExcludeOf(team2)).toEqual(['PIN'])
    expect(entryView(db, a).shareInherited).toEqual([{ name: 'PIN', group: 'Team' }])
    const details = groupDetails(db, team)
    expect([details.shareExclude, details.shareInherited]).toEqual([['PIN'], []])
    expect(details.fieldsBelow).toEqual(['PIN', 'Recovery'])
    expect(groupDetails(db, sub).shareInherited).toEqual([{ name: 'PIN', group: 'Team' }])
  })
})
