import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import type { Added, DocInfo, EngineReply, EntryDraft, EntryRow, EntryView, GroupDetails, GroupDraft, GroupView, SidebarView } from '../src/shared/engine'
import { checkEnvelope, checkRequest, LIMITS } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { addCustomIcon, addEntry, addGroup, createDatabase, findEntry as findEntryIn, recycleBin, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'
import * as U from '../src/renderer/src/undo'
import { pushHistory } from '../src/renderer/src/kdbx/itemData'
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
    expect(checkRequest({ action: 'reveal', doc: 'd', entry: 'e', field: 'x'.repeat(LIMITS.field + 1), version: null })).toBeNull()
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
    expect(a.password).toEqual({ value: '', hidden: true, filled: true })
    expect(a.notes).toEqual({ value: 'Recovery phone ends in 42.', hidden: false, filled: true })
    expect(a.path).toEqual([{ id: ids.mail, name: 'Mail' }])
    expect(a.hasTotp).toBe(true)
    const byKey = Object.fromEntries(a.custom.map((f) => [f.key, f]))
    expect(byKey.Room).toMatchObject({ value: '4B', hidden: false })
    expect(byKey.PIN).toMatchObject({ value: '', hidden: true, filled: true, protected: true })
    expect(byKey['TOTP Seed']).toMatchObject({ value: '', hidden: true, protected: false })
    expect(byKey.otp).toMatchObject({ value: '', hidden: true })
    expect(byKey.Title).toBeUndefined()

    const b = (await ask<EntryView>(vault, { action: 'entry', doc, entry: ids.b })).value!
    expect(b.username).toEqual({ value: '', hidden: true, filled: true })
    expect(b.notes).toEqual({ value: '', hidden: true, filled: true })
    expect(b.custom.find((f) => f.key === PK.PRIVATE_KEY)).toMatchObject({ value: '', hidden: true })
    expect(b.password).toMatchObject({ hidden: true })
    expect(b.path).toEqual([{ id: ids.root, name: 'Sample' }])

    // Searches: rows only, and a search in protected fields still sends no secret.
    const found = (await ask<EntryRow[]>(vault, { action: 'entries', doc, group: null, query: 'pin-9183', options: { protectedFields: true } })).value!
    expect(found.map((r) => r.id)).toEqual([ids.a])

    const all = sent.join('\n')
    for (const s of [...SECRETS, 'unprotected-is-still-hidden']) expect(all).not.toContain(s)
  })

  it('reveals one field on request', async () => {
    const { vault, doc, ids } = await opened()
    expect((await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'Password', version: null })).value).toBe('pw-mail-0451')
    expect((await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'PIN', version: null })).value).toBe('pin-9183')
    expect(await ask(vault, { action: 'reveal', doc, entry: ids.a, field: 'Nope', version: null })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(await ask(vault, { action: 'reveal', doc, entry: 'AAAAAAAAAAAAAAAAAAAAAA==', field: 'Password', version: null })).toMatchObject({ ok: false, error: 'unknown-item' })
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

describe('vault engine: the inspector (part 2, area 4)', () => {
  async function inspected(): Promise<{ vault: Vault; db: ReturnType<typeof createDatabase>; e: ReturnType<typeof addEntry>; sent: string[] }> {
    const db = createDatabase('Insp', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const work = addGroup(db, root)
    work.name = 'Work'
    work.defaultAutoTypeSeq = '{USERNAME}{ENTER}'
    const e = addEntry(db, work)
    e.fields.set('Title', 'Old title')
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('first-secret-1234'))
    pushHistory(e)
    e.fields.set('Title', 'Site')
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('second-secret-5678'))
    e.fields.set('otp', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP')
    e.fields.set('Room', '4B')
    e.binaries.set('key.txt', await db.createBinary(new TextEncoder().encode('file-secret-9911').buffer as ArrayBuffer))
    const vault = new Vault(undefined, { get: () => ({ db, name: 'x' }), list: () => [] })
    const sent: string[] = []
    const handle = vault.handle.bind(vault)
    vault.handle = async (raw) => {
      const reply = await handle(raw)
      const action = (raw as { request?: { action?: string } }).request?.action
      if (reply && action !== 'reveal' && action !== 'attachment' && action !== 'totp') sent.push(JSON.stringify(reply))
      return reply
    }
    return { vault, db, e, sent }
  }

  it('gives an entry with its place, history, attachments and one-time password, but no secret', async () => {
    const { vault, e, sent } = await inspected()
    const v = (await ask<EntryView>(vault, { action: 'entry', doc: 'd', entry: e.uuid.id })).value!
    expect(v.title.value).toBe('Site')
    expect(v.path.map((p) => p.name)).toEqual(['Work'])
    expect(v.inheritedSequence).toBe('{USERNAME}{ENTER}')
    expect(v.totpFields).toEqual(['otp'])
    expect(v.attachments).toEqual([{ name: 'key.txt', size: 16 }])
    expect(v.history).toHaveLength(1)
    expect(v.history[0].changed).toEqual(expect.arrayContaining(['title', 'password', 'totp', 'files']))

    const old = (await ask<EntryView>(vault, { action: 'version', doc: 'd', entry: e.uuid.id, index: 0 })).value!
    expect(old.title.value).toBe('Old title')
    expect(old.history).toEqual([])
    expect(await ask(vault, { action: 'version', doc: 'd', entry: e.uuid.id, index: 1 })).toMatchObject({ ok: false, error: 'unknown-item' })

    expect(sent.join('\n')).not.toMatch(/first-secret|second-secret|JBSWY3DPEHPK3PXP|file-secret/)
  })

  it('reveals a field of a version, the code and an attachment on request', async () => {
    const { vault, e } = await inspected()
    const reveal = (version: number | null) => ask(vault, { action: 'reveal', doc: 'd', entry: e.uuid.id, field: 'Password', version })
    expect((await reveal(null)).value).toBe('second-secret-5678')
    expect((await reveal(0)).value).toBe('first-secret-1234')
    expect(await reveal(3)).toMatchObject({ ok: false, error: 'unknown-item' })
    const totp = (await ask<{ code: string; period: number }>(vault, { action: 'totp', doc: 'd', entry: e.uuid.id })).value!
    expect(totp.code).toMatch(/^\d{6}$/)
    expect(totp.period).toBe(30)
    const file = (await ask<ArrayBuffer>(vault, { action: 'attachment', doc: 'd', entry: e.uuid.id, name: 'key.txt' })).value!
    expect(new TextDecoder().decode(file)).toBe('file-secret-9911')
    expect(await ask(vault, { action: 'attachment', doc: 'd', entry: e.uuid.id, name: 'nope' })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('gives a group, the field names in use and whether a deletion is for good', async () => {
    const { vault, db, e } = await inspected()
    const work = e.parentGroup!
    const g = (await ask<GroupDetails>(vault, { action: 'group', doc: 'd', group: work.uuid.id })).value!
    expect(g).toMatchObject({ name: 'Work', entries: 1, groups: 0, allEntries: 1, recycleBin: false, defaultAutoTypeSeq: '{USERNAME}{ENTER}' })
    expect(g.path?.map((p) => p.name)).toEqual(['Insp'])
    const root = (await ask<GroupDetails>(vault, { action: 'group', doc: 'd', group: db.getDefaultGroup().uuid.id })).value!
    expect(root.path).toBeNull()
    expect((await ask(vault, { action: 'fieldNames', doc: 'd' })).value).toEqual(['Room'])
    expect((await ask(vault, { action: 'deletesPermanently', doc: 'd', kind: 'entry', ids: [e.uuid.id] })).value).toBe(false)
    removeItem(db, e)
    expect((await ask(vault, { action: 'deletesPermanently', doc: 'd', kind: 'entry', ids: [e.uuid.id] })).value).toBe(true)
    expect(checkRequest({ action: 'deletesPermanently', doc: 'd', kind: 'meta', ids: [] })).toBeNull()
    expect(checkRequest({ action: 'version', doc: 'd', entry: 'e', index: -1 })).toBeNull()
  })
})

describe('vault engine: editing (part 2, area 5)', () => {
  function editable(): { vault: Vault; db: ReturnType<typeof createDatabase>; e: ReturnType<typeof addEntry>; doc: string } {
    const db = createDatabase('Edit', 'pw', null, fastKdf)
    const root = db.getDefaultGroup()
    const e = addEntry(db, root)
    e.fields.set('Title', 'Before')
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('secret-before'))
    const doc = 'doc-' + ++seq
    const vault = new Vault(undefined, { get: (id) => (id === doc ? { db, name: 'x' } : undefined), list: () => [] })
    return { vault, db, e, doc }
  }

  it('gives a draft with its secrets, applies it as one step to undo', async () => {
    const { vault, e, doc } = editable()
    const draft = (await ask<EntryDraft>(vault, { action: 'edit', doc, kind: 'entry', id: e.uuid.id })).value!
    expect(draft).toMatchObject({ title: 'Before', password: 'secret-before' })
    const r = await ask(vault, { action: 'commitEntry', doc, id: e.uuid.id, draft: { ...draft, title: 'After', password: 'secret-after' } })
    expect(r.value).toBe(true)
    expect(e.fields.get('Title')).toBe('After')
    expect(e.history).toHaveLength(1)
    expect(U.nextLabels(doc).undo).not.toBeNull()
    U.undoStep(doc)
    expect(e.fields.get('Title')).toBe('Before')
    expect((await ask(vault, { action: 'commitEntry', doc, id: 'AAAAAAAAAAAAAAAAAAAAAA==', draft })).value).toBe(false)
  })

  it('edits a group', async () => {
    const { vault, db, doc } = editable()
    const g = addGroup(db, db.getDefaultGroup())
    const draft = (await ask<GroupDraft>(vault, { action: 'edit', doc, kind: 'group', id: g.uuid.id })).value!
    expect((await ask(vault, { action: 'commitGroup', doc, id: g.uuid.id, draft: { ...draft, name: 'Renamed', enableSearching: false } })).value).toBe(true)
    expect(g.name).toBe('Renamed')
    expect(g.enableSearching).toBe(false)
  })

  it('refuses a malformed draft', async () => {
    const { vault, e, doc } = editable()
    const draft = (await ask<EntryDraft>(vault, { action: 'edit', doc, kind: 'entry', id: e.uuid.id })).value!
    const bad = (patch: Record<string, unknown>): Promise<unknown> => ask(vault, { action: 'commitEntry', doc, id: e.uuid.id, draft: { ...draft, ...patch } })
    expect(await bad({ evil: 1 })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ title: 42 })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ expiryTime: new Date(NaN) })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ custom: [{ key: 'x', value: 'y' }] })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ custom: [{ key: 'x', value: 'y', protected: false, url: false }] })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ attachments: [{ name: 'a', data: new Uint8Array(2) }] })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ totpText: 'JBSWY3DPEHPK3PXP', expiryTime: new Date(), custom: [{ key: 'x', value: 'y', protected: true, typed: true }] })).toMatchObject({ ok: true })
    expect(e.fields.get('Title')).toBe('Before')
  })

  it('keeps a new entry apart until it is applied, and forgets it when given up', async () => {
    const { vault, db, doc } = editable()
    const root = db.getDefaultGroup()
    const work = addGroup(db, root)
    const count = (): number => [...root.allEntries()].length
    const before = count()
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: null })).value!
    expect(a.group).toBe(work.uuid.id)
    expect(count()).toBe(before)
    // Shown like any entry meanwhile, with its place.
    const view = (await ask<EntryView>(vault, { action: 'entry', doc, entry: a.id })).value!
    expect(view.path.map((p) => p.id)).toEqual([work.uuid.id])
    expect((await ask(vault, { action: 'discard', doc, id: a.id })).value).toBe(true)
    expect(await ask(vault, { action: 'entry', doc, entry: a.id })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(count()).toBe(before)

    const b = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: 'from-browser' })).value!
    expect(b.draft.password).toBe('from-browser')
    expect((await ask(vault, { action: 'commitEntry', doc, id: b.id, draft: { ...b.draft, title: 'Made' } })).value).toBe(true)
    const made = findEntryIn(db, b.id)!
    expect(made.parentGroup).toBe(work)
    expect(made.fields.get('Title')).toBe('Made')
    expect(made.history).toEqual([])
    // Undone, it goes to the recycle bin (CR-048).
    U.undoStep(doc)
    expect(findEntryIn(db, b.id)?.parentGroup).toBe(recycleBin(db))
    U.redoStep(doc)
    expect(findEntryIn(db, b.id)?.parentGroup).toBe(work)
  })

  it('makes new items for the root out of the recycle bin, from templates only, and new groups the same way', async () => {
    const { vault, db, doc } = editable()
    const root = db.getDefaultGroup()
    const binned = addGroup(db, root)
    removeItem(db, binned)
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: binned.uuid.id, template: null, password: null })).value!
    expect(a.group).toBe(root.uuid.id)
    const g = (await ask<Added<GroupDraft>>(vault, { action: 'newGroup', doc, parent: null })).value!
    expect(g.group).toBe(root.uuid.id)
    expect(db.getGroup(g.id)).toBeUndefined()
    expect((await ask<GroupDetails>(vault, { action: 'group', doc, group: g.id })).value!.name.length).toBeGreaterThan(0)
    expect((await ask(vault, { action: 'commitGroup', doc, id: g.id, draft: { ...g.draft, name: 'Fresh' } })).value).toBe(true)
    expect(db.getGroup(g.id)?.name).toBe('Fresh')
    const templates = addGroup(db, root)
    db.meta.entryTemplatesGroup = templates.uuid
    const tpl = addEntry(db, templates)
    tpl.fields.set('Title', 'Server')
    const work = addGroup(db, root)
    const c = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: tpl.uuid.id, password: null })).value!
    expect(c.draft.title).toBe('Server')
    expect(work.entries).toHaveLength(0)
    expect(await ask(vault, { action: 'newEntry', doc, group: work.uuid.id, template: a.id, password: null })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('forgets new items when their database goes', async () => {
    const db = createDatabase('Gone', 'pw', null, fastKdf)
    let current: typeof db | undefined = db
    const vault = new Vault(undefined, { get: () => (current ? { db: current, name: 'x' } : undefined), list: () => [] })
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc: 'd', group: null, template: null, password: 'kept-secret' })).value!
    current = createDatabase('Gone', 'pw', null, fastKdf) // locked and unlocked: another object
    expect(await ask(vault, { action: 'entry', doc: 'd', entry: a.id })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect((await ask(vault, { action: 'commitEntry', doc: 'd', id: a.id, draft: a.draft })).value).toBe(false)
  })

  it('attaches files as one step to undo', async () => {
    const { vault, e, doc } = editable()
    const data = new TextEncoder().encode('hello').buffer as ArrayBuffer
    expect((await ask(vault, { action: 'attach', doc, entry: e.uuid.id, files: [{ name: 'a.txt', data }] })).value).toBe('Before')
    expect([...e.binaries.keys()]).toEqual(['a.txt'])
    U.undoStep(doc)
    expect(e.binaries.size).toBe(0)
  })
})
