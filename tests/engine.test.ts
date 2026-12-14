import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import type { DocInfo, EngineReply, EntryRow, EntryView, GroupView, SidebarView } from '../src/shared/engine'
import { checkEnvelope, checkRequest, LIMITS } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { addCustomIcon, addEntry, addGroup, createDatabase, recycleBin, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'
import { PK } from '../src/renderer/src/kdbx/passkey'
import { defaultSearchOptions, pinSearch } from '../src/renderer/src/kdbx/search'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

// Every secret of the test database: none may appear in anything the engine sends without `reveal`.
const SECRETS = ['pw-mail-0451', 'pin-9183', 'JBSWY3DPEHPK3PXP', 'otpauth-secret-7719', '-----BEGIN PRIVATE KEY-----xyz', 'protected-notes-3307', 'hidden-user-5521']

async function sample(): Promise<{ data: ArrayBuffer; ids: Record<string, string> }> {
  const db = createDatabase('Sample', 'master', null, fastKdf)
  const root = db.getDefaultGroup()
  const mail = addGroup(db, root)
  mail.name = 'Mail'
  const p = (s: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(s)

  const a = addEntry(db, mail)
  a.fields.set('Title', 'Mailbox')
  a.fields.set('UserName', 'sam@example.com')
  a.fields.set('URL', 'https://mail.example.com')
  a.fields.set('Password', p('pw-mail-0451'))
  a.fields.set('Notes', 'Recovery phone ends in 42.')
  a.fields.set('PIN', p('pin-9183'))
  a.fields.set('Room', '4B')
  // One-time password secrets and passkey keys are secrets even when another app left them unprotected.
  a.fields.set('TOTP Seed', 'JBSWY3DPEHPK3PXP')
  a.fields.set('otp', 'otpauth://totp/x?secret=otpauth-secret-7719')
  a.tags = ['mail', 'important']

  const b = addEntry(db, root)
  b.fields.set('Title', 'Odd one')
  b.fields.set('UserName', p('hidden-user-5521'))
  b.fields.set('Password', 'unprotected-is-still-hidden')
  b.fields.set('Notes', p('protected-notes-3307'))
  b.fields.set(PK.PRIVATE_KEY, '-----BEGIN PRIVATE KEY-----xyz')

  const data = await saveDatabase(db)
  return { data, ids: { root: root.uuid.id, mail: mail.uuid.id, a: a.uuid.id, b: b.uuid.id } }
}

let seq = 0
async function ask<T = unknown>(vault: Vault, request: unknown): Promise<EngineReply & { value?: T }> {
  const reply = await vault.handle({ id: ++seq, request })
  if (!reply) throw new Error('no reply')
  expect(reply.id).toBe(seq)
  return reply as EngineReply & { value?: T }
}

async function opened(): Promise<{ vault: Vault; doc: string; ids: Record<string, string>; sent: string[] }> {
  const vault = new Vault()
  const { data, ids } = await sample()
  // Everything the window receives, to check that no secret leaks out.
  const sent: string[] = []
  const handle = vault.handle.bind(vault)
  vault.handle = async (raw) => {
    const reply = await handle(raw)
    const request = (raw as { request?: { action?: string } }).request
    if (reply && request?.action !== 'reveal') sent.push(JSON.stringify(reply))
    return reply
  }
  const r = await ask<DocInfo>(vault, { action: 'open', data, password: 'master', keyFile: null, name: 'Sample.kdbx' })
  expect(r.ok).toBe(true)
  return { vault, doc: r.value!.doc, ids, sent }
}

describe('vault engine: requests', () => {
  it('refuses malformed envelopes and requests', () => {
    expect(checkEnvelope(null)).toBeNull()
    expect(checkEnvelope({ id: -1, request: {} })).toBeNull()
    expect(checkEnvelope({ id: 1, request: {}, extra: 1 })).toBeNull()
    expect(checkEnvelope({ id: 1.5, request: {} })).toBeNull()
    expect(checkEnvelope({ id: 1, request: { action: 'docs' } })).toEqual({ id: 1, request: { action: 'docs' } })

    expect(checkRequest({ action: 'docs' })).toEqual({ action: 'docs' })
    expect(checkRequest({ action: 'eval', code: '1' })).toBeNull()
    expect(checkRequest({ action: 'toString' })).toBeNull()
    expect(checkRequest({ action: 'docs', extra: true })).toBeNull()
    expect(checkRequest({ action: 'lock' })).toBeNull()
    expect(checkRequest({ action: 'lock', doc: '../x' })).toBeNull()
    expect(checkRequest({ action: 'lock', doc: 'a'.repeat(65) })).toBeNull()
    expect(checkRequest({ action: 'reveal', doc: 'd', entry: 'e', field: 'x'.repeat(LIMITS.field + 1) })).toBeNull()
    expect(checkRequest({ action: 'open', data: 'bytes', password: '', keyFile: null, name: 'x' })).toBeNull()
    expect(checkRequest({ action: 'open', data: new ArrayBuffer(4), password: '', keyFile: new Uint8Array(2), name: 'x' })).toBeNull()
    expect(checkRequest(Object.assign(Object.create({ polluted: true }), { action: 'docs' }))).toBeNull()
    expect(checkRequest([])).toBeNull()
  })

  it('fills in search options and ignores unknown ones', () => {
    const r = checkRequest({ action: 'entries', doc: 'd', group: null, query: 'x', options: { regex: true, evil: 'yes', fields: { title: false } } })
    expect(r).not.toBeNull()
    if (r?.action !== 'entries') throw new Error('expected entries')
    expect(r.options.regex).toBe(true)
    expect(r.options.fields.title).toBe(false)
    expect(r.options.fields.username).toBe(true)
    expect('evil' in r.options).toBe(false)
  })

  it('answers a refusal, never an exception', async () => {
    const vault = new Vault()
    expect(await vault.handle('nonsense')).toBeNull()
    expect(await ask(vault, { action: 'nope' })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await ask(vault, { action: 'groups', doc: 'missing' })).toMatchObject({ ok: false, error: 'unknown-doc' })
  })
})

describe('vault engine: databases', () => {
  it('opens, lists and locks a database', async () => {
    const { vault, doc } = await opened()
    const docs = await ask<DocInfo[]>(vault, { action: 'docs' })
    expect(docs.value).toEqual([{ doc, name: 'Sample.kdbx', title: 'Sample' }])
    expect(await ask(vault, { action: 'lock', doc })).toMatchObject({ ok: true })
    expect(vault.size).toBe(0)
    expect(await ask(vault, { action: 'groups', doc })).toMatchObject({ ok: false, error: 'unknown-doc' })
  })

  it('tells a wrong key and a file that is not a database apart', async () => {
    const vault = new Vault()
    const { data } = await sample()
    expect(await ask(vault, { action: 'open', data, password: 'wrong', keyFile: null, name: 'x' })).toMatchObject({ ok: false, error: 'wrong-key' })
    const junk = new TextEncoder().encode('not a database at all, just text').buffer as ArrayBuffer
    expect(await ask(vault, { action: 'open', data: junk, password: 'x', keyFile: null, name: 'x' })).toMatchObject({ ok: false, error: 'not-keepass' })
    expect(vault.size).toBe(0)
  })

  it('sends groups, rows and entries without their secrets', async () => {
    const { vault, doc, ids, sent } = await opened()
    const groups = (await ask<GroupView[]>(vault, { action: 'groups', doc })).value!
    expect(groups[0]).toMatchObject({ id: ids.root, parent: null })
    expect(groups.find((g) => g.id === ids.mail)).toMatchObject({ name: 'Mail', parent: ids.root, entries: 1 })

    const rows = (await ask<EntryRow[]>(vault, { action: 'entries', doc, group: ids.mail, query: '', options: {} })).value!
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ title: 'Mailbox', userName: 'sam@example.com', groupPath: 'Mail', tags: ['mail', 'important'], hasPassword: true, hasTotp: true })

    const a = (await ask<EntryView>(vault, { action: 'entry', doc, entry: ids.a })).value!
    expect(a.password).toEqual({ key: 'Password', hidden: true })
    const byKey = Object.fromEntries(a.fields.map((f) => [f.key, f]))
    expect(byKey.Room).toEqual({ key: 'Room', hidden: false, value: '4B' })
    expect(byKey.Notes).toEqual({ key: 'Notes', hidden: false, value: 'Recovery phone ends in 42.' })
    expect(byKey.PIN).toEqual({ key: 'PIN', hidden: true })
    expect(byKey['TOTP Seed']).toEqual({ key: 'TOTP Seed', hidden: true })
    expect(byKey.otp).toEqual({ key: 'otp', hidden: true })
    expect(byKey.Title).toBeUndefined()

    const b = (await ask<EntryView>(vault, { action: 'entry', doc, entry: ids.b })).value!
    expect(b.userName).toBe('')
    expect(b.fields.find((f) => f.key === 'UserName')).toEqual({ key: 'UserName', hidden: true })
    expect(b.fields.find((f) => f.key === 'Notes')).toEqual({ key: 'Notes', hidden: true })
    expect(b.fields.find((f) => f.key === PK.PRIVATE_KEY)).toEqual({ key: PK.PRIVATE_KEY, hidden: true })
    expect(b.password).toEqual({ key: 'Password', hidden: true })

    // Searches: rows only, and a search in protected fields still sends no secret.
    const found = (await ask<EntryRow[]>(vault, { action: 'entries', doc, group: null, query: 'pin-9183', options: { protectedFields: true } })).value!
    expect(found.map((r) => r.id)).toEqual([ids.a])

    const all = sent.join('\n')
    for (const s of [...SECRETS, 'unprotected-is-still-hidden']) expect(all).not.toContain(s)
  })

  it('reveals one field on request', async () => {
    const { vault, doc, ids } = await opened()
    expect((await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'Password' })).value).toBe('pw-mail-0451')
    expect((await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'PIN' })).value).toBe('pin-9183')
    expect(await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'Nope' })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(await ask(vault, { action: 'reveal', doc, entry: 'AAAAAAAAAAAAAAAAAAAAAA==', field: 'Password' })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('locks everything at once', async () => {
    const { vault } = await opened()
    expect(await ask(vault, { action: 'lockAll' })).toMatchObject({ ok: true })
    expect((await ask<DocInfo[]>(vault, { action: 'docs' })).value).toEqual([])
  })
})

describe('vault engine: databases held by the window (part 2)', () => {
  it('reads the very objects of its source, and sees their changes at once', async () => {
    const db = createDatabase('Held', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const vault = new Vault(undefined, { get: (id) => (id === 'doc1' ? { db, name: 'Held.kdbx' } : undefined), list: () => [['doc1', { db, name: 'Held.kdbx' }]] })
    expect((await ask<DocInfo[]>(vault, { action: 'docs' })).value).toEqual([{ doc: 'doc1', name: 'Held.kdbx', title: 'Held' }])
    const before = (await ask<GroupView[]>(vault, { action: 'groups', doc: 'doc1' })).value!
    const g = addGroup(db, root)
    g.name = 'Added'
    const after = (await ask<GroupView[]>(vault, { action: 'groups', doc: 'doc1' })).value!
    expect(after).toHaveLength(before.length + 1)
    expect(after.find((x) => x.name === 'Added')).toMatchObject({ parent: root.uuid.id, icon: 48, inRecycleBin: false, expired: false })
    expect(after.find((x) => x.recycleBin)).toMatchObject({ inRecycleBin: true })
    expect(await ask(vault, { action: 'groups', doc: 'doc2' })).toMatchObject({ ok: false, error: 'unknown-doc' })
  })

  it('lists custom icons', async () => {
    const db = createDatabase('Icons', 'pw', null, fastKdf)
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer
    const id = addCustomIcon(db, png)
    const vault = new Vault(undefined, { get: () => ({ db, name: 'x' }), list: () => [] })
    const icons = (await ask<{ id: string; data: ArrayBuffer }[]>(vault, { action: 'icons', doc: 'doc1' })).value!
    expect(icons.map((i) => i.id)).toEqual([id])
    expect(new Uint8Array(icons[0].data)).toEqual(new Uint8Array(png))
  })
})

describe('vault engine: the entry list (part 2, area 2)', () => {
  it('lists given entries in their order, without deleted ones unless the bin is shown', async () => {
    const db = createDatabase('List', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const [a, b, c] = ['A', 'B', 'C'].map((title) => {
      const e = addEntry(db, root)
      e.fields.set('Title', title)
      return e
    })
    removeItem(db, b)
    const bin = recycleBin(db)!
    const vault = new Vault(undefined, { get: () => ({ db, name: 'x' }), list: () => [] })
    const ids = [c.uuid.id, b.uuid.id, a.uuid.id, 'AAAAAAAAAAAAAAAAAAAAAA==']
    const shown = (await ask<EntryRow[]>(vault, { action: 'rows', doc: 'd', ids, group: root.uuid.id })).value!
    expect(shown.map((r) => r.title)).toEqual(['C', 'A'])
    const inBin = (await ask<EntryRow[]>(vault, { action: 'rows', doc: 'd', ids, group: bin.uuid.id })).value!
    expect(inBin.map((r) => r.title)).toEqual(['C', 'B', 'A'])
    expect(checkRequest({ action: 'rows', doc: 'd', ids: ['ok', '../no'], group: null })).toBeNull()
  })

  it('counts expired entries and lists a group that is gone as empty', async () => {
    const db = createDatabase('Exp', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const e = addEntry(db, root)
    e.fields.set('Title', 'Old')
    e.times.expires = true
    e.times.expiryTime = new Date(Date.now() - 1000)
    const vault = new Vault(undefined, { get: () => ({ db, name: 'x' }), list: () => [] })
    expect((await ask(vault, { action: 'expired', doc: 'd' })).value).toBe(1)
    const rows = (await ask<EntryRow[]>(vault, { action: 'entries', doc: 'd', group: root.uuid.id, query: '', options: {} })).value!
    expect(rows[0]).toMatchObject({ title: 'Old', expired: true })
    const gone = 'BBBBBBBBBBBBBBBBBBBBBB=='
    expect((await ask(vault, { action: 'entries', doc: 'd', group: gone, query: '', options: {} })).value).toEqual([])
    expect((await ask<EntryRow[]>(vault, { action: 'entries', doc: 'd', group: gone, query: 'old', options: {} })).value!.map((r) => r.title)).toEqual(['Old'])
  })
})

describe('vault engine: searches and tags (part 2, area 3)', () => {
  it('gives the counts when asked, the pinned searches and the tags outside the bin', async () => {
    const db = createDatabase('Side', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const a = addEntry(db, root)
    a.tags = ['Work', 'home']
    a.times.expires = true
    a.times.expiryTime = new Date(Date.now() - 1000)
    const b = addEntry(db, root)
    b.tags = ['work']
    const c = addEntry(db, root)
    c.tags = ['binned']
    removeItem(db, c)
    pinSearch(db, 'tag:Work', { ...defaultSearchOptions, caseSensitive: true })
    const vault = new Vault(undefined, { get: () => ({ db, name: 'x' }), list: () => [] })
    const view = (await ask<SidebarView>(vault, { action: 'sidebar', doc: 'd', counts: true })).value!
    expect(view.counts).toMatchObject({ 'is:expired': 1, 'has:totp': 0 })
    expect(view.tags).toEqual([
      { tag: 'home', count: 1 },
      { tag: 'Work', count: 2 }
    ])
    expect(view.pinned).toEqual([{ query: 'tag:Work', options: { ...defaultSearchOptions, caseSensitive: true } }])
    expect((await ask<SidebarView>(vault, { action: 'sidebar', doc: 'd', counts: false })).value!.counts).toBeNull()
    expect(checkRequest({ action: 'sidebar', doc: 'd', counts: 'yes' })).toBeNull()
  })
})
