import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import type { Added, CsvPreview, ImportLoaded, PasskeysImported, PasskeysLoaded, ImportSummary, AutoTypeView, BrowserStep, Created, SshKeyView, DocInfo, SettingsView, Merged, Unlocked, EngineReply, EntryDraft, CopyMenuFacts, EntryMenuFacts, EntryRow, EntryView, GroupDetails, GroupDraft, GroupMenuFacts, GroupView, ItemInfo, Pasted, SidebarView, TemplateMenuView, Undone } from '../src/shared/engine'
import { checkEnvelope, checkRequest, LIMITS } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { addCustomIcon, addEntry, addGroup, createDatabase, findEntry as findEntryIn, recycleBin, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'
import * as U from '../src/renderer/src/undo'
import { pushHistory } from '../src/renderer/src/kdbx/itemData'
import { b64url, hasPasskey, passkeyInfo, PK } from '../src/renderer/src/kdbx/passkey'
import { defaultSearchOptions, pinSearch } from '../src/renderer/src/kdbx/search'
import * as S from '../src/renderer/src/kdbx/ssh'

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
  vault.handle = async (raw, role) => {
    const reply = await handle(raw, role)
    const request = (raw as { request?: { action?: string } }).request
    if (reply && request?.action !== 'reveal') sent.push(JSON.stringify(reply))
    return reply
  }
  const r = await ask<DocInfo>(vault, { action: 'open', doc: 'sample', data, password: 'master', keyFile: null, key: null, name: 'Sample.kdbx', tree: null, keep: false })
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
    expect(checkRequest({ action: 'open', doc: 'd', data: 'bytes', password: '', keyFile: null, key: null, name: 'x', tree: null, keep: false })).toBeNull()
    expect(checkRequest({ action: 'open', doc: 'd', data: new ArrayBuffer(4), password: '', keyFile: new Uint8Array(2), key: null, name: 'x', tree: null, keep: false })).toBeNull()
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
    expect(await ask(vault, { action: 'open', doc: 'w', data, password: 'wrong', keyFile: null, key: null, name: 'x', tree: null, keep: false })).toMatchObject({ ok: false, error: 'wrong-key' })
    const junk = new TextEncoder().encode('not a database at all, just text').buffer as ArrayBuffer
    expect(await ask(vault, { action: 'open', doc: 'j', data: junk, password: 'x', keyFile: null, key: null, name: 'x', tree: null, keep: false })).toMatchObject({ ok: false, error: 'not-keepass' })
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
    const vault = new Vault({ get: (id) => (id === 'doc1' ? { db, name: 'Held.kdbx' } : undefined), list: () => [['doc1', { db, name: 'Held.kdbx' }]] })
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
    const vault = new Vault({ get: () => ({ db, name: 'x' }), list: () => [] })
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
    const vault = new Vault({ get: () => ({ db, name: 'x' }), list: () => [] })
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
    const vault = new Vault({ get: () => ({ db, name: 'x' }), list: () => [] })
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
    const vault = new Vault({ get: () => ({ db, name: 'x' }), list: () => [] })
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
    const vault = new Vault({ get: () => ({ db, name: 'x' }), list: () => [] })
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
    expect(g).toMatchObject({ name: 'Work', entries: 1, groups: 0, allEntries: 1, recycleBin: false, inRecycleBin: false, defaultAutoTypeSeq: '{USERNAME}{ENTER}' })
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
    const vault = new Vault({ get: (id) => (id === doc ? { db, name: 'x' } : undefined), list: () => [] })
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

  it("gives a new entry its group's icon when asked (CR-060), not from a template", async () => {
    const { vault, db, doc } = editable()
    const work = addGroup(db, db.getDefaultGroup())
    work.icon = 37
    const plain = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: null, groupIcon: false })).value!
    expect(plain.draft.icon).toBe(0)
    const iconed = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: null, groupIcon: true })).value!
    expect(iconed.draft.icon).toBe(37)
    expect(checkRequest({ action: 'newEntry', doc, group: null, template: null, password: null })).toBeNull()
  })

  it('keeps a new entry apart until it is applied, and forgets it when given up', async () => {
    const { vault, db, doc } = editable()
    const root = db.getDefaultGroup()
    const work = addGroup(db, root)
    const count = (): number => [...root.allEntries()].length
    const before = count()
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: null, groupIcon: false })).value!
    expect(a.group).toBe(work.uuid.id)
    expect(count()).toBe(before)
    // Shown like any entry meanwhile, with its place.
    const view = (await ask<EntryView>(vault, { action: 'entry', doc, entry: a.id })).value!
    expect(view.path.map((p) => p.id)).toEqual([work.uuid.id])
    expect((await ask(vault, { action: 'discard', doc, id: a.id })).value).toBe(true)
    expect(await ask(vault, { action: 'entry', doc, entry: a.id })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(count()).toBe(before)

    const b = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: null, password: 'from-browser', groupIcon: false })).value!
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
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: binned.uuid.id, template: null, password: null, groupIcon: false })).value!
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
    const c = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc, group: work.uuid.id, template: tpl.uuid.id, password: null, groupIcon: false })).value!
    expect(c.draft.title).toBe('Server')
    expect(work.entries).toHaveLength(0)
    expect(await ask(vault, { action: 'newEntry', doc, group: work.uuid.id, template: a.id, password: null, groupIcon: false })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('forgets new items when their database goes', async () => {
    const db = createDatabase('Gone', 'pw', null, fastKdf)
    let current: typeof db | undefined = db
    const vault = new Vault({ get: () => (current ? { db: current, name: 'x' } : undefined), list: () => [] })
    const a = (await ask<Added<EntryDraft>>(vault, { action: 'newEntry', doc: 'd', group: null, template: null, password: 'kept-secret', groupIcon: false })).value!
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

describe('vault engine: other changes and undo (part 2, area 6)', () => {
  function changeable(): { vault: Vault; db: ReturnType<typeof createDatabase>; doc: string; set: (d: ReturnType<typeof createDatabase> | undefined) => void } {
    let db: ReturnType<typeof createDatabase> | undefined = createDatabase('Change', 'pw', null, fastKdf)
    const first = db
    const doc = 'doc-' + ++seq
    const vault = new Vault({ get: (id) => (id === doc && db ? { db, name: 'x' } : undefined), list: () => [] })
    return { vault, db: first, doc, set: (d) => (db = d) }
  }
  const titled = (db: ReturnType<typeof createDatabase>, group: kdbxweb.KdbxGroup, title: string): kdbxweb.KdbxEntry => {
    const e = addEntry(db, group)
    e.fields.set('Title', title)
    return e
  }

  it('deletes into the recycle bin, undoes it, and empties the bin', async () => {
    const { vault, db, doc } = changeable()
    const root = db.getDefaultGroup()
    const g = addGroup(db, root)
    const a = titled(db, g, 'A')
    expect((await ask(vault, { action: 'delete', doc, kind: 'entry', ids: [a.uuid.id] })).value).toBe(g.uuid.id)
    expect(a.parentGroup).toBe(recycleBin(db))
    expect((await ask<{ undo: string | null }>(vault, { action: 'undoLabels', doc })).value!.undo).not.toBeNull()
    const undone = (await ask<Undone>(vault, { action: 'undo', doc, redo: false })).value!
    expect(undone).toMatchObject({ done: true, shown: { kind: 'entry', id: a.uuid.id, group: g.uuid.id, ancestors: [root.uuid.id] } })
    expect(a.parentGroup).toBe(g)
    expect((await ask<Undone>(vault, { action: 'undo', doc, redo: true })).value!.done).toBe(true)
    expect((await ask(vault, { action: 'emptyBin', doc })).value).toBe(1)
    expect(findEntryIn(db, a.uuid.id)).toBeUndefined()
    // Nothing more to undo or redo: said so.
    U.forget(doc)
    expect((await ask<Undone>(vault, { action: 'undo', doc, redo: false })).value).toEqual({ done: false, shown: null })
    // The root and the recycle bin aren't deleted.
    expect((await ask(vault, { action: 'delete', doc, kind: 'group', ids: [root.uuid.id] })).value).toBeNull()
  })

  it('moves entries and groups, and a group up or down', async () => {
    const { vault, db, doc } = changeable()
    const root = db.getDefaultGroup()
    const x = addGroup(db, root)
    const y = addGroup(db, root)
    const a = titled(db, x, 'A')
    expect((await ask(vault, { action: 'move', doc, kind: 'entry', ids: [a.uuid.id], target: y.uuid.id, place: 'into' })).value).toBe(true)
    expect(a.parentGroup).toBe(y)
    // Already there: nothing to do.
    expect((await ask(vault, { action: 'move', doc, kind: 'entry', ids: [a.uuid.id], target: y.uuid.id, place: 'into' })).value).toBe(false)
    expect((await ask(vault, { action: 'move', doc, kind: 'group', ids: [y.uuid.id], target: x.uuid.id, place: 'into' })).value).toBe(true)
    expect(y.parentGroup).toBe(x)
    // Into itself: refused.
    expect((await ask(vault, { action: 'move', doc, kind: 'group', ids: [x.uuid.id], target: y.uuid.id, place: 'into' })).value).toBe(false)
    U.undoStep(doc)
    expect(y.parentGroup).toBe(root)
    const order = (): string[] => root.groups.map((g) => g.uuid.id)
    const before = order()
    expect((await ask(vault, { action: 'moveGroupBy', doc, group: y.uuid.id, delta: -1 })).value).toBe(true)
    expect(order()).not.toEqual(before)
    U.undoStep(doc)
    expect(order()).toEqual(before)
    expect(await ask(vault, { action: 'moveGroupBy', doc, group: y.uuid.id, delta: 2 })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('adds and removes tags as one step, outside the recycle bin, and finds the entries with a tag', async () => {
    const { vault, db, doc } = changeable()
    const root = db.getDefaultGroup()
    const a = titled(db, root, 'A')
    const b = titled(db, root, 'B')
    const c = titled(db, root, 'C')
    removeItem(db, c)
    expect((await ask(vault, { action: 'retag', doc, ids: [a.uuid.id, b.uuid.id, c.uuid.id], add: ['work'], remove: [] })).value).toBe(2)
    expect(c.tags).toEqual([])
    expect((await ask(vault, { action: 'tagged', doc, tag: 'WORK' })).value).toEqual([a.uuid.id, b.uuid.id])
    expect((await ask(vault, { action: 'retag', doc, ids: [a.uuid.id], add: ['work'], remove: [] })).value).toBe(0)
    U.undoStep(doc)
    expect(a.tags).toEqual([])
    expect(b.tags).toEqual([])
  })

  it('lists an entry’s browser sites and revokes one kept in the entry, as an undoable edit (CR-070)', async () => {
    const { vault, db, doc } = changeable()
    const e = titled(db, db.getDefaultGroup(), 'Mail')
    e.fields.set('URL', 'https://mail.example.com')
    e.customData = new Map([['KeePassXC-Browser Settings', { value: JSON.stringify({ Allow: ['mail.example.com'], Deny: [] }) }]])
    const sites = (await ask<{ host: string; where: string }[]>(vault, { action: 'browserSites', doc, entry: e.uuid.id, decisions: {} })).value!
    expect(sites).toEqual([{ host: 'mail.example.com', allowed: true, where: 'entry' }])
    const history = e.history.length
    expect((await ask(vault, { action: 'browserRevoke', doc, entry: e.uuid.id, host: 'mail.example.com' })).value).toBe(true)
    expect(e.customData?.get('KeePassXC-Browser Settings')).toBeUndefined()
    expect(e.history.length).toBe(history + 1)
    expect((await ask(vault, { action: 'browserRevoke', doc, entry: e.uuid.id, host: 'mail.example.com' })).value).toBe(false)
    U.undoStep(doc)
    const back = db.getDefaultGroup().entries.find((x) => x.uuid.id === e.uuid.id)!
    expect(JSON.parse(back.customData!.get('KeePassXC-Browser Settings')!.value!).Allow).toEqual(['mail.example.com'])
    expect(await ask(vault, { action: 'browserSites', doc, entry: e.uuid.id, decisions: { x: 'yes' } })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('pins, names and unpins a search', async () => {
    const { vault, doc } = changeable()
    expect((await ask(vault, { action: 'pin', doc, query: ' mail ', options: { caseSensitive: true, evil: 1 } })).value).toBe(true)
    expect((await ask(vault, { action: 'namePin', doc, query: 'mail', name: 'Mail' })).value).toBe(true)
    const pinned = (await ask<SidebarView>(vault, { action: 'sidebar', doc, counts: false })).value!.pinned
    expect(pinned).toMatchObject([{ query: 'mail', name: 'Mail', options: { caseSensitive: true } }])
    expect(pinned[0].options).not.toHaveProperty('evil')
    expect((await ask(vault, { action: 'pin', doc, query: 'mail', options: {} })).value).toBe(false)
    expect((await ask(vault, { action: 'namePin', doc, query: 'mail', name: 'x' })).value).toBe(false)
  })

  it('copies and pastes within a database and to another, duplicates, and forgets the copy when its database goes', async () => {
    const one = changeable()
    const root = one.db.getDefaultGroup()
    const a = titled(one.db, root, 'A')
    const icon = addCustomIcon(one.db, new Uint8Array([1, 2, 3]).buffer as ArrayBuffer, 'dot')
    a.customIcon = new kdbxweb.KdbxUuid(icon)
    a.fields.set('Password', kdbxweb.ProtectedValue.fromString('copied-secret'))
    expect((await ask(one.vault, { action: 'copyItems', doc: one.doc, kind: 'entry', ids: [a.uuid.id] })).value).toBe(1)
    expect((await ask(one.vault, { action: 'copyItems', doc: one.doc, kind: 'group', ids: [root.uuid.id] })).value).toBe(0)
    const pasted = (await ask<Pasted>(one.vault, { action: 'paste', doc: one.doc, group: null })).value!
    expect(pasted).toMatchObject({ kind: 'entry', group: root.uuid.id })
    expect(findEntryIn(one.db, pasted.ids[0])!.fields.get('Title')).toBe('A')
    U.undoStep(one.doc)
    expect(findEntryIn(one.db, pasted.ids[0])?.parentGroup).toBe(recycleBin(one.db))

    // To another database open in the same vault: its custom icon comes along.
    const other = createDatabase('Other', 'pw', null, fastKdf)
    const vault = new Vault({
      get: (id) => (id === 'one' ? { db: one.db, name: 'one' } : id === 'two' ? { db: other, name: 'two' } : undefined),
      list: () => []
    })
    expect((await ask(vault, { action: 'copyItems', doc: 'one', kind: 'entry', ids: [a.uuid.id] })).value).toBe(1)
    const there = (await ask<Pasted>(vault, { action: 'paste', doc: 'two', group: null })).value!
    const copy = findEntryIn(other, there.ids[0])!
    expect(other.meta.customIcons.has(copy.customIcon!.id)).toBe(true)
    // Pasted into the recycle bin: into the root instead.
    const binned = addGroup(other, other.getDefaultGroup())
    removeItem(other, binned)
    expect((await ask<Pasted>(vault, { action: 'paste', doc: 'two', group: binned.uuid.id })).value!.group).toBe(other.getDefaultGroup().uuid.id)

    const dup = (await ask<string>(one.vault, { action: 'duplicate', doc: one.doc, kind: 'entry', id: a.uuid.id })).value!
    expect(findEntryIn(one.db, dup)?.parentGroup).toBe(root)
    expect((await ask(one.vault, { action: 'duplicate', doc: one.doc, kind: 'group', id: root.uuid.id })).value).toBeNull()

    // Locked: the copy is gone, even once unlocked again.
    one.set(undefined)
    one.set(createDatabase('Change', 'pw', null, fastKdf))
    expect((await ask(one.vault, { action: 'paste', doc: one.doc, group: null })).value).toBeNull()
  })

  it('adds, reuses and deletes custom icons, and counts their use', async () => {
    const { vault, db, doc } = changeable()
    const png = new Uint8Array([9, 9, 9]).buffer as ArrayBuffer
    const id = (await ask<string>(vault, { action: 'addIcon', doc, data: png, name: 'nine', reuse: true })).value!
    expect((await ask(vault, { action: 'addIcon', doc, data: png, name: 'again', reuse: true })).value).toBe(id)
    expect((await ask(vault, { action: 'addIcon', doc, data: png, name: 'again', reuse: false })).value).not.toBe(id)
    expect((await ask<{ id: string; name: string }[]>(vault, { action: 'icons', doc })).value![0]).toMatchObject({ id, name: 'nine' })
    const e = titled(db, db.getDefaultGroup(), 'E')
    e.customIcon = new kdbxweb.KdbxUuid(id)
    expect((await ask(vault, { action: 'iconUsage', doc, id })).value).toBe(1)
    expect((await ask(vault, { action: 'deleteIcon', doc, id })).value).toBe(true)
    expect(db.meta.customIcons.has(id)).toBe(false)
  })

  it('copies a suggested icon with the entry or group saved with it (CR-091)', async () => {
    const { vault, db, doc } = changeable()
    const [a, b] = (await ask<{ id: string }[]>(vault, { action: 'suggestedIcons' })).value!
    const e = titled(db, db.getDefaultGroup(), 'E')
    const draft = (await ask<EntryDraft>(vault, { action: 'edit', doc, kind: 'entry', id: e.uuid.id })).value!
    expect(db.meta.customIcons.size).toBe(0)
    await ask(vault, { action: 'commitEntry', doc, id: e.uuid.id, draft: { ...draft, customIcon: a.id } })
    expect([...db.meta.customIcons.keys()]).toEqual([a.id])
    expect(e.customIcon?.id).toBe(a.id)
    const g = db.getDefaultGroup()
    const group = (await ask<GroupDraft>(vault, { action: 'edit', doc, kind: 'group', id: g.uuid.id })).value!
    await ask(vault, { action: 'commitGroup', doc, id: g.uuid.id, draft: { ...group, customIcon: b.id } })
    expect([...db.meta.customIcons.keys()]).toEqual([a.id, b.id])
  })

  it('copies an icon of an installed set the same way, once offered (CR-093)', async () => {
    const { vault, db, doc } = changeable()
    const [known] = (await ask<{ id: string; data: ArrayBuffer }[]>(vault, { action: 'suggestedIcons' })).value!
    const icon = { id: 'AQIDBAUGBwgJCgsMDQ4PEA==', name: 'Lamp', data: known.data }
    expect((await ask(vault, { action: 'offeredIcon', id: icon.id })).value).toBeNull()
    expect((await ask(vault, { action: 'offeredIcon', id: known.id })).value).toMatchObject({ id: known.id })
    for (const bad of [{ ...icon, id: 'x' }, { ...icon, data: new ArrayBuffer(40) }, { ...icon, more: 1 }]) expect((await ask(vault, { action: 'offerIcon', icon: bad })).ok).toBe(false)
    expect((await ask(vault, { action: 'offerIcon', icon })).value).toBe(true)
    expect((await ask(vault, { action: 'offeredIcon', id: icon.id })).value).toEqual(icon)
    expect(db.meta.customIcons.size).toBe(0)
    const e = titled(db, db.getDefaultGroup(), 'E')
    const draft = (await ask<EntryDraft>(vault, { action: 'edit', doc, kind: 'entry', id: e.uuid.id })).value!
    await ask(vault, { action: 'commitEntry', doc, id: e.uuid.id, draft: { ...draft, customIcon: icon.id } })
    expect(db.meta.customIcons.get(icon.id)?.name).toBe('Lamp')
  })

  it('restores and deletes versions, makes templates, each a step to undo', async () => {
    const { vault, db, doc } = changeable()
    const e = titled(db, db.getDefaultGroup(), 'Old')
    pushHistory(e)
    e.fields.set('Title', 'New')
    expect((await ask(vault, { action: 'restoreVersion', doc, entry: e.uuid.id, index: 0 })).value).toBe(true)
    expect(e.fields.get('Title')).toBe('Old')
    U.undoStep(doc)
    expect(e.fields.get('Title')).toBe('New')
    expect(await ask(vault, { action: 'restoreVersion', doc, entry: e.uuid.id, index: 5 })).toMatchObject({ ok: false, error: 'unknown-item' })
    // An undone edit is an edit too: its values went into the history.
    const versions = e.history.length
    const first = e.history[0]
    expect((await ask(vault, { action: 'deleteVersion', doc, entry: e.uuid.id, index: 0 })).value).toBe(true)
    expect(e.history).toHaveLength(versions - 1)
    U.undoStep(doc)
    expect(e.history[0]).toBe(first)

    // No templates group: nothing made.
    expect((await ask(vault, { action: 'makeTemplate', doc, entry: e.uuid.id, keep: true })).value).toBeNull()
    db.meta.entryTemplatesGroup = addGroup(db, db.getDefaultGroup()).uuid
    const copy = (await ask<{ id: string; group: string }>(vault, { action: 'makeTemplate', doc, entry: e.uuid.id, keep: true })).value!
    expect(copy.id).not.toBe(e.uuid.id)
    expect(db.meta.entryTemplatesGroup?.id).toBe(copy.group)
    const moved = (await ask<{ id: string; group: string }>(vault, { action: 'makeTemplate', doc, entry: e.uuid.id, keep: false })).value!
    expect(moved).toEqual({ id: e.uuid.id, group: copy.group })
    U.undoStep(doc)
    expect(e.parentGroup).toBe(db.getDefaultGroup())
  })

  it('refuses malformed change requests', async () => {
    const { vault, doc } = changeable()
    const bad = (r: Record<string, unknown>): Promise<unknown> => ask(vault, { doc, ...r })
    expect(await bad({ action: 'move', kind: 'entry', ids: [], target: 'x', place: 'beside' })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ action: 'retag', ids: [], add: [1], remove: [] })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ action: 'undo', redo: 'yes' })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ action: 'addIcon', data: 'not bytes', name: '', reuse: false })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await bad({ action: 'paste', group: null, extra: 1 })).toMatchObject({ ok: false, error: 'bad-request' })
  })
})

describe('vault engine: menus (part 2, area 7)', () => {
  function menus(): { vault: Vault; db: ReturnType<typeof createDatabase>; doc: string } {
    const db = createDatabase('Menus', 'pw', null, fastKdf)
    const doc = 'doc-' + ++seq
    return { vault: new Vault({ get: (id) => (id === doc ? { db, name: 'x' } : undefined), list: () => [] }), db, doc }
  }

  it('names what the Copy menu offers, without a value (CR-089)', async () => {
    const { vault, db, doc } = menus()
    const e = addEntry(db, db.getDefaultGroup())
    const secret = kdbxweb.ProtectedValue.fromString('copy-secret-123')
    e.fields.set('UserName', 'sam-value')
    e.fields.set('Password', secret)
    for (const key of ['PIN', 'KPH: PASSKEY_STORAGE', 'KPEX_PASSKEY_PRIVATE_KEY_PEM', 'KP2A_URL_1', '_etm_template']) e.fields.set(key, secret)
    e.fields.set('Customer No', 'customer-value')
    e.fields.set('Empty', '')
    e.fields.set('otp', kdbxweb.ProtectedValue.fromString('otpauth://totp/a?secret=JBSWY3DPEHPK3PXP'))
    const r = await ask<CopyMenuFacts>(vault, { action: 'copyMenu', doc, entry: e.uuid.id })
    expect(r.value).toEqual({ userName: true, password: true, totp: true, url: false, fields: ['PIN', 'Customer No'] })
    for (const value of ['copy-secret-123', 'sam-value', 'customer-value', 'JBSWY3DPEHPK3PXP']) expect(JSON.stringify(r)).not.toContain(value)
    // A native menu holds at most 40 items.
    for (let i = 0; i < 60; i++) e.fields.set(`Field ${i}`, 'x')
    expect((await ask<CopyMenuFacts>(vault, { action: 'copyMenu', doc, entry: e.uuid.id })).value!.fields).toHaveLength(35)
    expect(await ask(vault, { action: 'copyMenu', doc, entry: 'gone' })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('says what an entry menu enables, without a secret', async () => {
    const { vault, db, doc } = menus()
    const root = db.getDefaultGroup()
    const a = addEntry(db, root)
    a.fields.set('Title', 'A')
    a.fields.set('UserName', 'sam')
    a.fields.set('Password', kdbxweb.ProtectedValue.fromString('menu-secret-123'))
    a.fields.set('URL', 'https://a.example')
    a.tags = ['work']
    const b = addEntry(db, root)
    b.tags = ['home', 'work']
    const one = await ask<EntryMenuFacts>(vault, { action: 'entryMenu', doc, ids: [a.uuid.id], tag: 'home' })
    expect(JSON.stringify(one)).not.toContain('menu-secret-123')
    expect(one.value).toMatchObject({
      found: 1,
      permanent: false,
      tagged: false,
      one: { userName: true, password: true, totp: false, url: 'https://a.example', autoType: true, canBeTemplate: false, templates: false }
    })
    const both = (await ask<EntryMenuFacts>(vault, { action: 'entryMenu', doc, ids: [a.uuid.id, b.uuid.id], tag: 'home' })).value!
    expect(both).toMatchObject({ found: 2, tagged: true, one: null })
    expect(both.tags).toEqual([
      { tag: 'home', all: false, some: true },
      { tag: 'work', all: true, some: true }
    ])
    expect((await ask<EntryMenuFacts>(vault, { action: 'entryMenu', doc, ids: [], tag: null })).value!.found).toBe(0)
  })

  it('says what a group menu enables', async () => {
    const { vault, db, doc } = menus()
    const root = db.getDefaultGroup()
    const x = addGroup(db, root)
    const y = addGroup(db, root)
    addGroup(db, x)
    removeItem(db, addEntry(db, root))
    const facts = async (id: string): Promise<GroupMenuFacts> => (await ask<GroupMenuFacts>(vault, { action: 'groupMenu', doc, id })).value!
    expect(await facts(root.uuid.id)).toMatchObject({ root: true, bin: false, up: false, down: false, permanent: false })
    expect(await facts(x.uuid.id)).toMatchObject({ root: false, children: true, up: false, down: true })
    expect(await facts(y.uuid.id)).toMatchObject({ children: false, up: true, down: false })
    const bin = recycleBin(db)!
    expect(await facts(bin.uuid.id)).toMatchObject({ bin: true, items: 1, up: false, down: false, permanent: true })
    expect((await ask(vault, { action: 'binContents', doc })).value).toEqual({ entries: 1, groups: 0 })
    expect(await ask(vault, { action: 'groupMenu', doc, id: 'AAAAAAAAAAAAAAAAAAAAAA==' })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('names items for a confirmation, and gives the templates', async () => {
    const { vault, db, doc } = menus()
    const root = db.getDefaultGroup()
    const g = addGroup(db, root)
    g.name = 'Work'
    const e = addEntry(db, g)
    e.fields.set('Title', 'Mail')
    expect((await ask<ItemInfo[]>(vault, { action: 'itemsInfo', doc, kind: 'group', ids: [g.uuid.id, root.uuid.id] })).value).toEqual([{ id: g.uuid.id, name: 'Work', permanent: false }])
    expect((await ask<ItemInfo[]>(vault, { action: 'itemsInfo', doc, kind: 'entry', ids: [e.uuid.id] })).value![0].name).toBe('Mail')
    expect((await ask<TemplateMenuView>(vault, { action: 'templateMenu', doc, group: null })).value).toEqual({ items: null, target: true, group: null })
    const templates = addGroup(db, root)
    templates.name = 'Templates'
    db.meta.entryTemplatesGroup = templates.uuid
    addEntry(db, templates).fields.set('Title', 'Server')
    const view = (await ask<TemplateMenuView>(vault, { action: 'templateMenu', doc, group: g.uuid.id })).value!
    expect(view.group).toBe('Templates')
    expect(view.items).toHaveLength(1)
    removeItem(db, g)
    expect((await ask<TemplateMenuView>(vault, { action: 'templateMenu', doc, group: g.uuid.id })).value!.target).toBe(false)
  })
})

describe('vault engine: unlock, lock, save and files (part 2, area 8)', () => {
  const opening = (doc: string, data: ArrayBuffer, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    action: 'open', doc, data, password: 'master', keyFile: null, key: null, name: 'S.kdbx', tree: null, keep: false, ...extra
  })

  it('unlocks as the doc asked, keeps the key when asked, and unlocks with that key', async () => {
    const { data } = await sample()
    const vault = new Vault()
    const r = (await ask<Unlocked>(vault, opening('tab1', data, { keep: true }))).value!
    expect(r).toMatchObject({ doc: 'tab1', name: 'S.kdbx', title: 'Sample' })
    expect(r.key).toBeInstanceOf(ArrayBuffer)
    expect((await ask<ArrayBuffer>(vault, { action: 'masterKey', doc: 'tab1' })).value!.byteLength).toBe(r.key!.byteLength)
    const again = await ask<Unlocked>(vault, opening('tab2', data, { password: null, key: r.key }))
    expect(again.value).toMatchObject({ doc: 'tab2', key: null })
    expect(await ask(vault, opening('tab3', data, { password: null, key: new Uint8Array(70).buffer }))).toMatchObject({ ok: false, error: 'wrong-key' })
  })

  it('locks: forgets the database and its undo steps, and gives its groups to show them open again', async () => {
    const { data, ids } = await sample()
    const vault = new Vault()
    await ask(vault, opening('t', data))
    await ask(vault, { action: 'delete', doc: 't', kind: 'entry', ids: [ids.a] })
    expect(U.nextLabels('t').undo).not.toBeNull()
    const known = (await ask<string[]>(vault, { action: 'lock', doc: 't' })).value!
    expect(known).toEqual(expect.arrayContaining([ids.root, ids.mail]))
    expect(U.nextLabels('t').undo).toBeNull()
    expect(await ask(vault, { action: 'groups', doc: 't' })).toMatchObject({ ok: false, error: 'unknown-doc' })
    // Opened again with the tree it had: the groups shown open stay so.
    const r = (await ask<Unlocked>(vault, opening('t', data, { tree: { expanded: [ids.mail], known } }))).value!
    expect(r.expanded).toContain(ids.mail)
    expect((await ask(vault, { action: 'lock', doc: 'nothing' })).value).toBeNull()
  })

  it('creates a database, saves it, and merges a version changed elsewhere', async () => {
    const vault = new Vault()
    const made = (await ask<Created>(vault, { action: 'create', doc: 'new', name: 'Fresh', password: 'pw', keyFile: null, keep: false, presets: null })).value!
    expect(made.data.byteLength).toBeGreaterThan(0)
    expect(made.key).toBeNull()
    await ask(vault, { action: 'saved', doc: 'new' })
    const root = (await ask<GroupView[]>(vault, { action: 'groups', doc: 'new' })).value!.find((g) => g.parent === null)!
    const bytes = (await ask<ArrayBuffer>(vault, { action: 'save', doc: 'new', expanded: [root.id] })).value!
    // Elsewhere: the same file opened and changed.
    const other = new Vault()
    await ask(other, opening('o', bytes, { password: 'pw' }))
    const added = (await ask<Added<EntryDraft>>(other, { action: 'newEntry', doc: 'o', group: null, template: null, password: null, groupIcon: false })).value!
    await ask(other, { action: 'commitEntry', doc: 'o', id: added.id, draft: { ...added.draft, title: 'From elsewhere' } })
    const changed = (await ask<ArrayBuffer>(other, { action: 'save', doc: 'o', expanded: [] })).value!
    const merged = (await ask<Merged>(vault, { action: 'merge', doc: 'new', data: changed, expanded: [root.id] })).value!
    expect(merged.ahead).toBe(false)
    expect((await ask<EntryRow[]>(vault, { action: 'entries', doc: 'new', group: null, query: 'From elsewhere', options: {} })).value).toHaveLength(1)
    // Another master key on disk: said so.
    const foreign = (await ask<Created>(other, { action: 'create', doc: 'f', name: 'Other', password: 'other', keyFile: null, keep: false, presets: null })).value!
    expect(await ask(vault, { action: 'merge', doc: 'new', data: foreign.data, expanded: [] })).toMatchObject({ ok: false, error: 'other-key' })
  })

  it('exports a group into a new database held apart', async () => {
    const { data, ids } = await sample()
    const vault = new Vault()
    await ask(vault, opening('src', data))
    const out = (await ask<Created>(vault, { action: 'exportGroup', doc: 'src', group: ids.mail, into: 'out', password: 'x', keyFile: null, keep: true })).value!
    expect(out.key).toBeInstanceOf(ArrayBuffer)
    const rows = (await ask<EntryRow[]>(vault, { action: 'entries', doc: 'out', group: null, query: '', options: {} })).value!
    expect(rows.map((r) => r.title)).toEqual(['Mailbox'])
    expect(await ask(vault, { action: 'exportGroup', doc: 'src', group: 'AAAAAAAAAAAAAAAAAAAAAA==', into: 'x', password: 'x', keyFile: null, keep: false })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('drops undo steps on request, and tells what failed without a value', async () => {
    const { data, ids } = await sample()
    const vault = new Vault()
    await ask(vault, opening('d', data))
    await ask(vault, { action: 'delete', doc: 'd', kind: 'entry', ids: [ids.b] })
    expect((await ask(vault, { action: 'dropUndo', doc: 'd' })).value).toBe(true)
    expect((await ask(vault, { action: 'dropUndo', doc: 'd' })).value).toBe(false)
    const bad = await ask(vault, { action: 'merge', doc: 'd', data: new Uint8Array([3, 217, 162, 154, 103, 251, 75, 181, 0, 0, 0, 0]).buffer, expanded: [] })
    expect(bad).toMatchObject({ ok: false, error: 'failed' })
    expect(typeof (bad as { detail?: string }).detail).toBe('string')
  })
})

describe('vault engine: database settings and presets (part 2, area 9)', () => {
  it('gives the settings without the browser keys, and applies changes, a new master key included', async () => {
    const { data, ids } = await sample()
    const vault = new Vault()
    await ask(vault, { action: 'open', doc: 's', data, password: 'master', keyFile: null, key: null, name: 'S', tree: null, keep: false })
    const db = vault.heldDatabase('s')!
    db.meta.customData.set('KPXC_BROWSER_Chrome', { value: 'browser-key-4471' })
    const view = (await ask<SettingsView>(vault, { action: 'settings', doc: 's' })).value!
    expect(JSON.stringify(view)).not.toContain('browser-key-4471')
    expect(view).toMatchObject({ kdbx4: true, keyFile: false, settings: { name: 'Sample' } })
    expect(view.format).toMatch(/^KDBX 4/)
    expect(view.groups.find((g) => g.id === ids.mail)).toMatchObject({ path: 'Mail', ancestors: [] })
    const change = { settings: { ...view.settings, name: 'Renamed', historyMaxItems: 3 }, upgrade: false, disconnect: view.connections.map((c) => c.id), connect: [], key: { password: 'next', keyFile: 'keep' } }
    expect((await ask(vault, { action: 'applySettings', doc: 's', ...change })).value).toBe(true)
    expect(db.meta.name).toBe('Renamed')
    expect(db.meta.historyMaxItems).toBe(3)
    expect(view.connections.map((c) => c.id)).toEqual(['Chrome'])
    expect(db.meta.customData.has('KPXC_BROWSER_Chrome')).toBe(false)
    // The new key opens the saved file.
    const saved = (await ask<ArrayBuffer>(vault, { action: 'save', doc: 's', expanded: [] })).value!
    expect(await ask(new Vault(), { action: 'open', doc: 'x', data: saved, password: 'next', keyFile: null, key: null, name: 'S', tree: null, keep: false })).toMatchObject({ ok: true })
    // No key at all: refused, with its reason.
    const none = await ask(vault, { action: 'applySettings', doc: 's', ...change, key: { password: '', keyFile: null } })
    expect(none).toMatchObject({ ok: false, error: 'failed' })
    expect(await ask(vault, { action: 'applySettings', doc: 's', ...change, settings: { ...change.settings, cipher: 'rot13' } })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('connects a database with a browser connection of another unlocked one, without showing its key', async () => {
    const vault = new Vault()
    for (const doc of ['home', 'demo']) {
      const { data } = await sample()
      await ask(vault, { action: 'open', doc, data, password: 'master', keyFile: null, key: null, name: doc, tree: null, keep: false })
    }
    const home = vault.heldDatabase('home')!
    const demo = vault.heldDatabase('demo')!
    home.meta.name = 'Home'
    home.meta.customData.set('KPXC_BROWSER_Chrome', { value: 'browser-key-4471' })
    const view = (await ask<SettingsView>(vault, { action: 'settings', doc: 'demo' })).value!
    expect(view.available).toEqual([{ id: 'Chrome', database: 'Home' }])
    expect(JSON.stringify(view)).not.toContain('browser-key-4471')
    expect((await ask<SettingsView>(vault, { action: 'settings', doc: 'home' })).value!.available).toEqual([])
    const change = { settings: view.settings, upgrade: false, disconnect: [], connect: ['Chrome', 'Unknown'], key: null }
    expect((await ask(vault, { action: 'applySettings', doc: 'demo', ...change })).value).toBe(true)
    expect(demo.meta.customData.get('KPXC_BROWSER_Chrome')?.value).toBe('browser-key-4471')
    expect([...demo.meta.customData.keys()].filter((k) => k.startsWith('KPXC_BROWSER_'))).toEqual(['KPXC_BROWSER_Chrome'])
    expect((await ask<SettingsView>(vault, { action: 'settings', doc: 'demo' })).value!.available).toEqual([])
  })

  it('keeps the generator presets in the database', async () => {
    const vault = new Vault()
    await ask(vault, { action: 'create', doc: 'p', name: 'P', password: 'pw', keyFile: null, keep: false, presets: null })
    expect((await ask(vault, { action: 'presets', doc: 'p' })).value).toBeNull()
    // CR-090: a new database starts with the presets given, cleaned.
    const start = { start: 'gone', presets: [{ id: 'long', name: 'Long', length: 999, upper: true, lower: true, digits: true, symbols: false, excludeAmbiguous: false, include: '' }] }
    await ask(vault, { action: 'create', doc: 'q', name: 'Q', password: 'pw', keyFile: null, keep: false, presets: start })
    expect((await ask(vault, { action: 'presets', doc: 'q' })).value).toMatchObject({ start: 'default', presets: [{ id: 'default' }, { id: 'long', length: 64 }] })
    const preset = { id: 'pin', name: 'PIN', length: 6, upper: false, lower: false, digits: true, symbols: false, excludeAmbiguous: false, include: '' }
    expect((await ask(vault, { action: 'setPresets', doc: 'p', start: 'pin', presets: [preset] })).value).toBe(true)
    const stored = (await ask<{ start: string; presets: { id: string }[] }>(vault, { action: 'presets', doc: 'p' })).value!
    expect(stored.start).toBe('pin')
    expect(stored.presets.map((p) => p.id)).toContain('pin')
  })
})

describe('vault engine: the panel, auto-type and SSH keys (part 2, area 10)', () => {
  it('searches for the panel without a secret, and gives a code and auto-type steps on request', async () => {
    const { vault, doc, ids, sent } = await opened()
    const chips = await ask(vault, { action: 'panelChips', docs: [doc, 'gone'], hidePredefined: false, hidden: [] })
    expect(chips.ok).toBe(true)
    const found = await ask<{ results: { id: string; doc: string }[]; error: string | null }>(vault, {
      action: 'panelSearch',
      docs: [{ doc, name: 'Sample.kdbx' }],
      query: 'mailbox',
      options: defaultSearchOptions,
      window: null,
      byTitle: false
    })
    expect(found.value!.error).toBeNull()
    expect(found.value!.results.map((r) => r.id)).toEqual([ids.a])
    for (const reply of sent) for (const secret of SECRETS) expect(reply).not.toContain(secret)
    const code = await ask<{ code: string } | null>(vault, { action: 'panelTotp', doc, entry: ids.a })
    expect(code.ok).toBe(true)
    const typed = (await ask<AutoTypeView>(vault, { action: 'autoType', doc, entry: ids.a, sequence: '{PASSWORD}', window: null })).value!
    expect(JSON.stringify(typed)).toContain('pw-mail-0451')
    expect(await ask(vault, { action: 'autoType', doc, entry: 'nope', sequence: null, window: null })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(await ask(vault, { action: 'panelSearch', docs: [{ doc }], query: '', options: defaultSearchOptions, window: null, byTitle: false })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('gives the SSH key of an entry, and the keys to add at unlock', async () => {
    const { vault, doc, ids } = await opened()
    expect((await ask<SshKeyView>(vault, { action: 'sshKey', doc, entry: ids.a })).value).toMatchObject({ problem: 'none', settings: null, file: null, passphrase: '' })
    const key = new TextEncoder().encode('-----BEGIN OPENSSH PRIVATE KEY-----').buffer as ArrayBuffer
    const files = S.writeSettings([{ name: 'id_ed25519', data: key }], { ...S.newSettings('id_ed25519'), addAtOpen: true })
    expect((await ask(vault, { action: 'attach', doc, entry: ids.a, files })).ok).toBe(true)
    const view = (await ask<SshKeyView>(vault, { action: 'sshKey', doc, entry: ids.a })).value!
    expect(view).toMatchObject({ problem: null, passphrase: 'pw-mail-0451', title: 'Mailbox' })
    expect(view.file!.byteLength).toBe(key.byteLength)
    expect((await ask<SshKeyView[]>(vault, { action: 'sshAutoKeys', doc })).value!.map((k) => k.entry)).toEqual([ids.a])
  })
})

describe('vault engine: the browser bridge (part 2, area 10)', () => {
  const docsOf = (doc: string, readOnly = false): { doc: string; name: string; readOnly: boolean }[] => [{ doc, name: 'Sample.kdbx', readOnly }]
  const request = (action: string, message: Record<string, unknown> = {}, connections: { id: string; key: string }[] = []) => ({ id: 1, action, message, connections })
  const browser = async (vault: Vault, doc: string, r: ReturnType<typeof request>, readOnly = false, autoAllow = false, decisions: Record<string, boolean> = {}): Promise<BrowserStep> =>
    (await ask<BrowserStep>(vault, { action: 'browser', request: r, docs: docsOf(doc, readOnly), decisions, expired: false, autoAllow })).value!
  const answer = async (vault: Vault, step: BrowserStep, given: unknown): Promise<BrowserStep> => {
    if (!('ask' in step)) throw new Error('no question')
    return (await ask<BrowserStep>(vault, { action: 'browserAnswer', token: step.token, answer: given })).value!
  }

  it('with every unlocked database searched, stays connected through one while the active tab is not connected', async () => {
    const { vault, doc: home } = await opened()
    const { data } = await sample()
    const demo = (await ask<DocInfo>(vault, { action: 'open', doc: 'demo', data, password: 'master', keyFile: null, key: null, name: 'Demo.kdbx', tree: null, keep: false })).value!.doc
    const run = async (docs: string[], r: ReturnType<typeof request>): Promise<BrowserStep> =>
      (await ask<BrowserStep>(vault, { action: 'browser', request: r, docs: docs.map((d) => ({ doc: d, name: d, readOnly: false })), decisions: {}, expired: false, autoAllow: false })).value!
    await answer(vault, await run([home], request('associate', { key: 'conn-key' })), 'laptop')
    const hashOf = async (d: string): Promise<string> => ((await run([d], request('get-databasehash'))) as unknown as { reply: { params: { hash: string } } }).reply.params.hash
    const [homeHash, demoHash] = [await hashOf(home), await hashOf(demo)]
    expect(homeHash).not.toBe(demoHash)
    // Demo active, not connected; Home connected and searched too.
    const both = [demo, home]
    expect(await run(both, request('get-databasehash', { connectedKeys: [homeHash] }))).toMatchObject({ reply: { params: { hash: homeHash } } })
    expect(await run(both, request('test-associate', { id: 'laptop', key: 'conn-key' }))).toMatchObject({ reply: { params: { id: 'laptop', hash: homeHash } } })
    // Nothing known: the active tab's, to connect it.
    expect(await run(both, request('get-databasehash', { connectedKeys: [] }))).toMatchObject({ reply: { params: { hash: demoHash } } })
    // The extension still remembers Demo, whose connection was removed: Home's.
    expect(await run(both, request('get-databasehash', { connectedKeys: [demoHash, homeHash] }))).toMatchObject({ reply: { params: { hash: homeHash } } })
    // The active tab's own when it is connected too.
    await answer(vault, await run([demo], request('associate', { key: 'demo-key' })), 'desk')
    expect(await run(both, request('get-databasehash', { connectedKeys: [homeHash, demoHash] }))).toMatchObject({ reply: { params: { hash: demoHash } } })
    // Only the active tab searched: as before.
    expect(await run([demo], request('get-databasehash', { connectedKeys: [homeHash] }))).toMatchObject({ reply: { params: { hash: demoHash } } })
    expect(await run([demo], request('test-associate', { id: 'laptop', key: 'conn-key' }))).toMatchObject({ reply: { error: 8 } })
  })

  it('connects after asking a name, then gives logins the user allowed, and remembers the answer', async () => {
    const { vault, doc, ids } = await opened()
    const asked = await browser(vault, doc, request('associate', { key: 'conn-key' }))
    expect(asked).toMatchObject({ ask: { type: 'associate', database: 'Sample', taken: [] } })
    const connected = await answer(vault, asked, '  laptop ')
    expect(connected).toMatchObject({ reply: { params: { id: 'laptop' } }, effects: { changed: [doc], lock: null } })
    // A token answers once.
    expect(await ask(vault, { action: 'browserAnswer', token: (asked as { token: string }).token, answer: 'x' })).toMatchObject({ ok: false, error: 'unknown-item' })
    expect(await browser(vault, doc, request('test-associate', { id: 'laptop', key: 'conn-key' }))).toMatchObject({ reply: { params: { id: 'laptop' } } })
    expect(await browser(vault, doc, request('test-associate', { id: 'laptop', key: 'wrong' }))).toMatchObject({ reply: { error: 8 } })

    const keys = [{ id: 'laptop', key: 'conn-key' }]
    const login = request('get-logins', { url: 'https://mail.example.com/login', keys }, keys)
    const access = await browser(vault, doc, login)
    expect(access).toMatchObject({ ask: { type: 'access', entries: [{ id: `${doc}:${ids.a}`, title: 'Mailbox' }] } })
    const given = await answer(vault, access, { allow: [`${doc}:${ids.a}`], deny: [], remember: true })
    if (!('reply' in given)) throw new Error('no reply')
    expect(given.reply).toMatchObject({ params: { count: 1 } })
    expect(JSON.stringify(given.reply)).toContain('pw-mail-0451')
    expect(Object.values(given.effects.decided!)).toContain(true)
    // A malformed answer is a refusal.
    const again = await browser(vault, doc, login)
    expect(await answer(vault, again, { allow: 'all' })).toMatchObject({ reply: { error: 19 } })
  })

  it('gives logins without asking when allowed so, says so, remembers nothing, and keeps remembered refusals (CR-069)', async () => {
    const { vault, doc, ids } = await opened()
    const connected = await answer(vault, await browser(vault, doc, request('associate', { key: 'conn-key' })), 'laptop')
    expect(connected).toMatchObject({ reply: { params: { id: 'laptop' } } })
    const keys = [{ id: 'laptop', key: 'conn-key' }]
    const login = request('get-logins', { url: 'https://mail.example.com/login', keys }, keys)
    const given = await browser(vault, doc, login, false, true)
    if (!('reply' in given)) throw new Error('asked')
    expect(given.reply).toMatchObject({ params: { count: 1 } })
    expect(given.effects).toMatchObject({ allowed: { site: 'mail.example.com', logins: 1 }, decided: null, used: [ids.a] })
    // A refusal remembered on this computer still counts.
    const denied = await answer(vault, await browser(vault, doc, login), { allow: [], deny: [`${doc}:${ids.a}`], remember: true })
    if (!('reply' in denied)) throw new Error('asked')
    const refused = await browser(vault, doc, login, false, true, denied.effects.decided!)
    expect(refused).toMatchObject({ reply: { error: 15 }, effects: { allowed: null } })
  })

  it('refuses to connect a read-only database without asking, and passes generated passwords and locks to the window', async () => {
    const { vault, doc } = await opened()
    expect(await browser(vault, doc, request('associate', { key: 'k' }), true)).toMatchObject({ reply: { error: 6 } })
    const generate = await browser(vault, doc, request('generate-password'))
    expect(generate).toMatchObject({ ask: { type: 'generate' } })
    expect(await answer(vault, generate, 'Gen-pw-1')).toMatchObject({ reply: { params: { password: 'Gen-pw-1' } }, effects: { generated: 'Gen-pw-1' } })
    expect(await answer(vault, await browser(vault, doc, request('generate-password')), 42)).toMatchObject({ reply: { error: 6 } })
    expect(await browser(vault, doc, request('lock-database'))).toMatchObject({ effects: { lock: doc } })
    expect(await browser(vault, doc, request('no-such-action'))).toMatchObject({ reply: { error: 12 } })
    expect(await ask(vault, { action: 'browser', request: { id: 1, action: 'x', message: [], connections: [] }, docs: docsOf(doc), decisions: {}, expired: false, autoAllow: false })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('answers "not opened" when the database locks while the user is asked', async () => {
    const { vault, doc } = await opened()
    const asked = await browser(vault, doc, request('associate', { key: 'k' }))
    await ask(vault, { action: 'lock', doc })
    expect(await answer(vault, asked, 'laptop')).toMatchObject({ reply: { error: 6 }, effects: { changed: [] } })
  })
})

describe('vault engine: the transport switch (part 2)', () => {
  it('gives the root with the unlock, the groups holding an item, and words its labels in the language asked', async () => {
    const { vault, doc, ids } = await opened()
    const other = await sample()
    expect((await ask<Unlocked>(new Vault(), { action: 'open', doc: 'r', data: other.data, password: 'master', keyFile: null, key: null, name: 'R', tree: null, keep: false })).value!.root).toBe(other.ids.root)
    expect((await ask(vault, { action: 'ancestors', doc, kind: 'entry', id: ids.a })).value).toEqual([ids.mail, ids.root])
    expect((await ask(vault, { action: 'ancestors', doc, kind: 'group', id: ids.root })).value).toEqual([])
    expect(await ask(vault, { action: 'ancestors', doc, kind: 'entry', id: 'nope' })).toMatchObject({ ok: false, error: 'unknown-item' })
    try {
      expect((await ask(vault, { action: 'language', setting: 'fr', systemLocale: 'en-US' })).value).toBe(true)
      const draft = (await ask<EntryDraft>(vault, { action: 'edit', doc, kind: 'entry', id: ids.a })).value!
      await ask(vault, { action: 'commitEntry', doc, id: ids.a, draft: { ...draft, title: 'Boîte' } })
      expect((await ask<{ undo: string }>(vault, { action: 'undoLabels', doc })).value!.undo).toBe('la modification')
      expect(await ask(vault, { action: 'language', setting: 'klingon', systemLocale: 'en' })).toMatchObject({ ok: false, error: 'bad-request' })
    } finally {
      await ask(vault, { action: 'language', setting: 'en', systemLocale: 'en' })
    }
  })
})

describe('vault engine: what a window may have (part 3)', () => {
  const asWindow = async <T = unknown>(vault: Vault, request: unknown): Promise<EngineReply & { value?: T }> => {
    const reply = await vault.handle({ id: ++seq, request }, 'window')
    return reply as EngineReply & { value?: T }
  }

  it('refuses a window the master key, key files, auto-type steps and copies, and gives them to the main process', async () => {
    const { vault, doc, ids } = await opened()
    for (const request of [
      { action: 'masterKey', doc },
      { action: 'newKeyFile' },
      { action: 'autoType', doc, entry: ids.a, sequence: null, window: null },
      { action: 'forClipboard', doc, entry: ids.a, field: 'Password', version: null }
    ]) {
      expect(await asWindow(vault, request)).toMatchObject({ ok: false, error: 'bad-request' })
      expect((await ask(vault, request)).ok).toBe(true)
    }
    expect((await ask(vault, { action: 'forClipboard', doc, entry: ids.a, field: 'Password', version: null })).value).toEqual({ text: 'pw-mail-0451', secret: true })
    expect((await ask(vault, { action: 'forClipboard', doc, entry: ids.a, field: 'Room', version: null })).value).toEqual({ text: '4B', secret: false })
    expect((await ask(vault, { action: 'forClipboard', doc, entry: ids.a, field: 'TOTP Seed', version: null })).value).toMatchObject({ secret: true })
    expect((await ask<ArrayBuffer>(vault, { action: 'newKeyFile' })).value!.byteLength).toBeGreaterThan(100)
  })

  it('gives a window no master key after an unlock, and no SSH key file or passphrase', async () => {
    const { data, ids } = await sample()
    const vault = new Vault()
    const opened = (await asWindow<Unlocked>(vault, { action: 'open', doc: 'w', data, password: 'master', keyFile: null, key: null, name: 'W', tree: null, keep: true })).value!
    expect(opened.key).toBeNull()
    const key = new TextEncoder().encode('-----BEGIN OPENSSH PRIVATE KEY-----').buffer as ArrayBuffer
    await ask(vault, { action: 'attach', doc: 'w', entry: ids.a, files: S.writeSettings([{ name: 'id', data: key }], { ...S.newSettings('id'), addAtOpen: true }) })
    expect((await asWindow<SshKeyView>(vault, { action: 'sshKey', doc: 'w', entry: ids.a })).value).toMatchObject({ problem: null, file: null, passphrase: '' })
    expect((await asWindow<SshKeyView[]>(vault, { action: 'sshAutoKeys', doc: 'w' })).value).toMatchObject([{ problem: null, file: null, passphrase: '' }])
    expect((await ask<SshKeyView>(vault, { action: 'sshKey', doc: 'w', entry: ids.a })).value).toMatchObject({ passphrase: 'pw-mail-0451' })
    const created = (await asWindow<Created>(vault, { action: 'create', doc: 'n', name: 'N', password: 'p', keyFile: null, keep: true, presets: null })).value!
    expect(created.key).toBeNull()
  })
})

describe('vault engine: one window per database (CR-059)', () => {
  const as = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, 'window', client)) as EngineReply & { value?: T }
  const forWindow = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request, as: client })) as EngineReply & { value?: T }
  const openAs = async (vault: Vault, client: string, doc: string): Promise<void> => {
    const { data } = await sample()
    expect((await as(vault, client, { action: 'open', doc, data, password: 'master', keyFile: null, key: null, name: doc, tree: null, keep: false })).ok).toBe(true)
  }

  it("refuses a window another window's database, and lists only its own", async () => {
    const vault = new Vault()
    await openAs(vault, 'w1', 'doc1')
    await openAs(vault, 'w2', 'w2-doc1')
    expect((await as(vault, 'w1', { action: 'sidebar', doc: 'doc1', counts: false })).ok).toBe(true)
    expect(await as(vault, 'w2', { action: 'sidebar', doc: 'doc1', counts: false })).toMatchObject({ ok: false, error: 'unknown-doc' })
    // Nor may a window open over a database another one holds.
    const { data } = await sample()
    expect(await as(vault, 'w2', { action: 'open', doc: 'doc1', data, password: 'master', keyFile: null, key: null, name: 'x', tree: null, keep: false })).toMatchObject({ ok: false, error: 'unknown-doc' })
    expect((await as<DocInfo[]>(vault, 'w1', { action: 'docs' })).value!.map((d) => d.doc)).toEqual(['doc1'])
    expect((await ask<DocInfo[]>(vault, { action: 'docs' })).value!.map((d) => d.doc).sort()).toEqual(['doc1', 'w2-doc1'])
  })

  it('pastes in a window what another window copied, until its database locks', async () => {
    const vault = new Vault()
    await openAs(vault, 'w1', 'doc1')
    await openAs(vault, 'w2', 'w2-doc1')
    const entry = [...vault.heldDatabase('doc1')!.getDefaultGroup().allEntries()][0]
    expect((await as(vault, 'w2', { action: 'copied' })).value).toBe(0)
    expect((await as(vault, 'w1', { action: 'copyItems', doc: 'doc1', kind: 'entry', ids: [entry.uuid.id] })).value).toBe(1)
    expect((await as(vault, 'w2', { action: 'copied' })).value).toBe(1)
    const pasted = (await as<Pasted>(vault, 'w2', { action: 'paste', doc: 'w2-doc1', group: null })).value!
    expect(pasted).toMatchObject({ kind: 'entry' })
    expect(pasted.ids[0]).not.toBe(entry.uuid.id)
    expect(findEntryIn(vault.heldDatabase('w2-doc1')!, pasted.ids[0])?.fields.get('Title')).toEqual(entry.fields.get('Title'))
    // Its database locked in the first window: nothing left to paste.
    expect((await as(vault, 'w1', { action: 'lock', doc: 'doc1' })).ok).toBe(true)
    expect((await as(vault, 'w2', { action: 'copied' })).value).toBe(0)
    expect((await as(vault, 'w2', { action: 'paste', doc: 'w2-doc1', group: null })).value).toBeNull()
  })

  it('lets only the main process name a window, move a database and ask who has it', async () => {
    const vault = new Vault()
    await openAs(vault, 'w1', 'doc1')
    expect(await vault.handle({ id: ++seq, request: { action: 'docs' }, as: 'w1' }, 'window', 'w2')).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await as(vault, 'w2', { action: 'transfer', doc: 'doc1', to: 'w2' })).toMatchObject({ ok: false, error: 'bad-request' })
    expect(await as(vault, 'w2', { action: 'ownerOf', doc: 'doc1' })).toMatchObject({ ok: false, error: 'bad-request' })
    expect((await ask(vault, { action: 'ownerOf', doc: 'doc1' })).value).toBe('w1')
    expect((await forWindow(vault, 'w1', { action: 'sidebar', doc: 'doc1', counts: false })).ok).toBe(true)
    expect(await forWindow(vault, 'w2', { action: 'sidebar', doc: 'doc1', counts: false })).toMatchObject({ ok: false, error: 'unknown-doc' })

    expect((await ask(vault, { action: 'transfer', doc: 'doc1', to: 'w2' })).ok).toBe(true)
    expect((await ask(vault, { action: 'ownerOf', doc: 'doc1' })).value).toBe('w2')
    expect((await as(vault, 'w2', { action: 'sidebar', doc: 'doc1', counts: false })).ok).toBe(true)
    expect(await as(vault, 'w1', { action: 'sidebar', doc: 'doc1', counts: false })).toMatchObject({ ok: false, error: 'unknown-doc' })
    expect((await ask(vault, { action: 'ownerOf', doc: 'nothing' })).value).toBeNull()
  })

  it('gives the main process a database it opens for a window', async () => {
    const vault = new Vault()
    const { data } = await sample()
    expect((await forWindow(vault, 'w3', { action: 'open', doc: 'w3-doc1', data, password: 'master', keyFile: null, key: null, name: 'x', tree: null, keep: false })).ok).toBe(true)
    expect((await ask(vault, { action: 'ownerOf', doc: 'w3-doc1' })).value).toBe('w3')
    expect((await as(vault, 'w3', { action: 'sidebar', doc: 'w3-doc1', counts: false })).ok).toBe(true)
  })

  it("locks one window's databases when it goes, and only its own on Lock All", async () => {
    const vault = new Vault()
    await openAs(vault, 'w1', 'doc1')
    await openAs(vault, 'w1', 'doc2')
    await openAs(vault, 'w2', 'w2-doc1')
    expect((await as(vault, 'w1', { action: 'lockAll' })).ok).toBe(true)
    expect((await ask<DocInfo[]>(vault, { action: 'docs' })).value!.map((d) => d.doc)).toEqual(['w2-doc1'])
    await openAs(vault, 'w1', 'doc1')
    vault.lockClient('w2')
    expect((await ask<DocInfo[]>(vault, { action: 'docs' })).value!.map((d) => d.doc)).toEqual(['doc1'])
    expect((await ask(vault, { action: 'ownerOf', doc: 'w2-doc1' })).value).toBeNull()
    vault.lockAll()
    expect(vault.size).toBe(0)
    expect((await ask(vault, { action: 'ownerOf', doc: 'doc1' })).value).toBeNull()
  })

  it('checks the window an envelope names, and the shapes of transfer and ownerOf', () => {
    expect(checkEnvelope({ id: 1, request: {}, as: 'w1' })).toMatchObject({ as: 'w1' })
    expect(checkEnvelope({ id: 1, request: {}, as: 5 })).toBeNull()
    expect(checkEnvelope({ id: 1, request: {}, extra: 1 })).toBeNull()
    expect(checkRequest({ action: 'transfer', doc: 'd', to: 'w1' })).not.toBeNull()
    expect(checkRequest({ action: 'transfer', doc: 'd' })).toBeNull()
    expect(checkRequest({ action: 'ownerOf', doc: 7 })).toBeNull()
  })
})

describe('vault engine: CSV import (CR-063)', () => {
  const as = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, 'window', client)) as EngineReply & { value?: T }
  const forWindow = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request, as: client })) as EngineReply & { value?: T }
  const csv = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer
  const options = { encoding: 'auto', separator: '', qualifier: '"', escape: 'double', header: null, trim: true, skipEmpty: true, dateOrder: 'auto', groupSeparator: '/' }
  const FILE = 'Title,Username,Password,URL,Group\nMailbox,sam@example.com,pw-mail-0451,https://mail.example.com,Mail\nBank,me,csv-secret-8812,https://bank.example,Money/Banks\n'

  const setUp = async (): Promise<{ vault: Vault; token: string }> => {
    const vault = new Vault()
    const { data } = await sample()
    expect((await as(vault, 'w1', { action: 'open', doc: 'd1', data, password: 'master', keyFile: null, key: null, name: 'd1', tree: null, keep: false })).ok).toBe(true)
    // Only the main process loads a file, for a window it names.
    expect(await as(vault, 'w1', { action: 'importLoad', kind: 'csv', name: 'x.csv', files: [{ name: 'x.csv', data: csv(FILE) }] })).toMatchObject({ ok: false, error: 'bad-request' })
    const loaded = await forWindow<ImportLoaded>(vault, 'w1', { action: 'importLoad', kind: 'csv', name: 'export.csv', files: [{ name: 'export.csv', data: csv(FILE) }] })
    expect(loaded.value).toMatchObject({ name: 'export.csv', size: FILE.length })
    return { vault, token: loaded.value!.token }
  }

  it('previews the file for its window only, with passwords as dots', async () => {
    const { vault, token } = await setUp()
    expect(await as(vault, 'w2', { action: 'importPreview', token, options, mapping: null })).toMatchObject({ ok: false, error: 'unknown-item' })
    const preview = (await as<CsvPreview>(vault, 'w1', { action: 'importPreview', token, options, mapping: null })).value!
    expect(preview).toMatchObject({ total: 2, width: 5, format: null, options: { separator: ',', encoding: 'utf-8', header: true } })
    expect(JSON.stringify(preview)).not.toContain('csv-secret-8812')
    expect(preview.rows[1]).toEqual(['Bank', 'me', '••••••••', 'https://bank.example', 'Money/Banks'])
    // A column mapped to a protected field by hand is hidden too.
    const mapping = [...preview.mapping.slice(0, 3), { kind: 'custom', name: 'URL', protected: true }, preview.mapping[4]]
    expect((await as<CsvPreview>(vault, 'w1', { action: 'importPreview', token, options, mapping })).value!.rows[1][3]).toBe('••••••••')
  })

  it('imports into a new group of the database chosen, as one step to undo, and forgets the file', async () => {
    const { vault, token } = await setUp()
    const preview = (await as<CsvPreview>(vault, 'w1', { action: 'importPreview', token, options, mapping: null })).value!
    // Another window's database can't be the target.
    expect(await as(vault, 'w2', { action: 'importRun', token, doc: 'd1', group: null, csv: { options, mapping: preview.mapping } })).toMatchObject({ ok: false, error: 'unknown-doc' })
    const summary = (await as<ImportSummary>(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: null, csv: { options, mapping: preview.mapping } })).value!
    expect(summary).toMatchObject({ entries: 2, groups: 3, skipped: [], duplicates: 1, inClear: true })
    const db = vault.heldDatabase('d1')!
    const top = db.getDefaultGroup().groups.find((g) => g.uuid.id === summary.group)!
    expect(top.name).toBe('Imported from export.csv')
    expect(top.groups.map((g) => g.name)).toEqual(['Mail', 'Money'])
    const bank = [...top.allEntries()].find((e) => e.fields.get('Title') === 'Bank')!
    expect(bank.parentGroup?.name).toBe('Banks')
    expect((bank.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('csv-secret-8812')
    expect((await as<{ undo: string | null }>(vault, 'w1', { action: 'undoLabels', doc: 'd1' })).value!.undo).toBe('Import')
    // Undo takes the whole import away.
    await as(vault, 'w1', { action: 'undo', doc: 'd1', redo: false })
    expect(top.parentGroup).not.toBe(db.getDefaultGroup())
    // The file is gone once imported.
    expect(await as(vault, 'w1', { action: 'importPreview', token, options, mapping: null })).toMatchObject({ ok: false, error: 'unknown-item' })
  })

  it('imports under the group chosen; drops files when asked, or when their window goes', async () => {
    const { vault, token } = await setUp()
    const db = vault.heldDatabase('d1')!
    const mail = db.getDefaultGroup().groups.find((g) => g.name === 'Mail')!
    const preview = (await as<CsvPreview>(vault, 'w1', { action: 'importPreview', token, options, mapping: null })).value!
    const summary = (await as<ImportSummary>(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: mail.uuid.id, csv: { options, mapping: preview.mapping } })).value!
    expect(mail.groups.some((g) => g.uuid.id === summary.group)).toBe(true)
    const again = (await forWindow<ImportLoaded>(vault, 'w1', { action: 'importLoad', kind: 'csv', name: 'b.csv', files: [{ name: 'b.csv', data: csv(FILE) }] })).value!
    expect((await as(vault, 'w2', { action: 'importDrop', token: again.token })).ok).toBe(true)
    expect((await as(vault, 'w1', { action: 'importPreview', token: again.token, options, mapping: null })).ok).toBe(true)
    expect((await as(vault, 'w1', { action: 'importDrop', token: again.token })).ok).toBe(true)
    expect((await as(vault, 'w1', { action: 'importPreview', token: again.token, options, mapping: null })).ok).toBe(false)
    const third = (await forWindow<ImportLoaded>(vault, 'w1', { action: 'importLoad', kind: 'csv', name: 'c.csv', files: [{ name: 'c.csv', data: csv(FILE) }] })).value!
    vault.lockClient('w1')
    expect((await ask(vault, { action: 'importPreview', token: third.token, options, mapping: null })).ok).toBe(false)
  })

  it('checks the shapes of import requests', () => {
    expect(checkRequest({ action: 'importPreview', token: 't', options, mapping: null })).not.toBeNull()
    expect(checkRequest({ action: 'importPreview', token: 't', options: { ...options, separator: ';;' }, mapping: null })).toBeNull()
    expect(checkRequest({ action: 'importPreview', token: 't', options: { ...options, encoding: 'ebcdic' }, mapping: null })).toBeNull()
    expect(checkRequest({ action: 'importRun', token: 't', doc: 'd', group: null, csv: { options, mapping: [{ kind: 'field', field: 'secret' }] } })).toBeNull()
    expect(checkRequest({ action: 'importRun', token: 't', doc: 'd', group: null, csv: { options, mapping: [{ kind: 'custom', name: 'PIN', protected: true }, { kind: 'ignore' }] } })).not.toBeNull()
    expect(checkRequest({ action: 'importRun', token: 't', doc: 'd', group: null, csv: null })).not.toBeNull()
    expect(checkRequest({ action: 'importRead', token: 't', password: null, keyFile: null })).not.toBeNull()
    expect(checkRequest({ action: 'importRead', token: 't', password: 5, keyFile: null })).toBeNull()
    expect(checkRequest({ action: 'importLoad', kind: 'lastpass', name: 'x', files: [{ name: 'x', data: new ArrayBuffer(1) }] })).toBeNull()
    expect(checkRequest({ action: 'importLoad', kind: '1pux', name: 'x', files: [] })).toBeNull()
  })
})

describe('vault engine: .passkey files (CR-067)', () => {
  const as = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, 'window', client)) as EngineReply & { value?: T }
  const forWindow = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request, as: client })) as EngineReply & { value?: T }
  const pem = async (): Promise<string> => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64')
    return `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`
  }
  const file = async (rp: string, username: string): Promise<{ text: string; key: string; id: string }> => {
    const key = await pem()
    const id = b64url(crypto.getRandomValues(new Uint8Array(16)))
    return { text: JSON.stringify({ relyingParty: rp, url: '', username, credentialId: id, userHandle: 'dXNlcg', privateKey: key }), key, id }
  }
  const data = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer

  const setUp = async (): Promise<{ vault: Vault; sent: string[] }> => {
    const vault = new Vault()
    const sent: string[] = []
    const handle = vault.handle.bind(vault)
    vault.handle = async (raw, role, client) => {
      const reply = await handle(raw, role, client)
      if (role === 'window') sent.push(JSON.stringify(reply))
      return reply
    }
    const { data: db } = await sample()
    expect((await as(vault, 'w1', { action: 'open', doc: 'd1', data: db, password: 'master', keyFile: null, key: null, name: 'd1', tree: null, keep: false })).ok).toBe(true)
    return { vault, sent }
  }

  it('loads files for the main process only, says what is wrong with each, and never shows a key to the window', async () => {
    const { vault, sent } = await setUp()
    const a = await file('example.com', 'me')
    const files = [
      { name: 'a.passkey', data: data(a.text), problem: null },
      { name: 'b.passkey', data: data('{}'), problem: null },
      { name: 'c.passkey', data: null, problem: 'too-big' }
    ]
    expect(await as(vault, 'w1', { action: 'passkeysLoad', files })).toMatchObject({ ok: false, error: 'bad-request' })
    const loaded = (await forWindow<PasskeysLoaded>(vault, 'w1', { action: 'passkeysLoad', files })).value!
    expect(loaded.files).toEqual([
      { name: 'a.passkey', relyingParty: 'example.com', username: 'me', problem: null },
      { name: 'b.passkey', relyingParty: '', username: '', problem: 'missing' },
      { name: 'c.passkey', relyingParty: '', username: '', problem: 'too-big' }
    ])
    // Another window can't use them.
    expect(await as(vault, 'w2', { action: 'passkeysRun', token: loaded.token, doc: 'd1', entry: null, group: null })).toMatchObject({ ok: false, error: 'unknown-doc' })
    const done = (await as<PasskeysImported>(vault, 'w1', { action: 'passkeysRun', token: loaded.token, doc: 'd1', entry: null, group: null })).value!
    const db = vault.heldDatabase('d1')!
    expect(done).toMatchObject({ group: db.getDefaultGroup().uuid.id, replaced: false })
    expect(done.entries).toHaveLength(1)
    const e = findEntryIn(db, done.entries[0])!
    expect(e.fields.get('Title')).toBe('example.com')
    expect(e.fields.get('URL')).toBe('https://example.com')
    expect((e.fields.get(PK.PRIVATE_KEY) as kdbxweb.ProtectedValue).getText()).toBe(a.key)
    // Imported once: the token is gone.
    expect((await as(vault, 'w1', { action: 'passkeysRun', token: loaded.token, doc: 'd1', entry: null, group: null })).ok).toBe(false)
    expect((await as<{ undo: string | null }>(vault, 'w1', { action: 'undoLabels', doc: 'd1' })).value!.undo).toBe('Import Passkey')
    await as(vault, 'w1', { action: 'undo', doc: 'd1', redo: false })
    expect(findEntryIn(db, done.entries[0])?.parentGroup).not.toBe(db.getDefaultGroup())
    expect(sent.join()).not.toContain(a.key.slice(40, 80))
  })

  it('puts one passkey on an entry, replacing its own as one step to undo', async () => {
    const { vault } = await setUp()
    const db = vault.heldDatabase('d1')!
    const target = [...db.getDefaultGroup().allEntries()].find((x) => x.fields.get('Title') === 'Mailbox')!
    const first = await file('mail.example.com', 'sam')
    const run = async (text: string): Promise<PasskeysImported> => {
      const loaded = (await forWindow<PasskeysLoaded>(vault, 'w1', { action: 'passkeysLoad', files: [{ name: 'x.passkey', data: data(text), problem: null }] })).value!
      return (await as<PasskeysImported>(vault, 'w1', { action: 'passkeysRun', token: loaded.token, doc: 'd1', entry: target.uuid.id, group: null })).value!
    }
    expect(await run(first.text)).toEqual({ entries: [target.uuid.id], group: null, replaced: false })
    expect(passkeyInfo(target)!.credentialId).toBe(first.id)
    expect((await as<EntryMenuFacts>(vault, 'w1', { action: 'entryMenu', doc: 'd1', ids: [target.uuid.id], tag: null })).value!.one!.passkey).toBe(true)
    const second = await file('mail.example.com', 'sam')
    expect((await run(second.text)).replaced).toBe(true)
    expect(passkeyInfo(target)!.credentialId).toBe(second.id)
    expect(target.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue)
    await as(vault, 'w1', { action: 'undo', doc: 'd1', redo: false })
    const back = findEntryIn(db, target.uuid.id)!
    expect(passkeyInfo(back)!.credentialId).toBe(first.id)
  })

  it('exports an entry’s passkey to the main process only', async () => {
    const { vault } = await setUp()
    const db = vault.heldDatabase('d1')!
    const a = await file('example.com', 'me')
    const loaded = (await forWindow<PasskeysLoaded>(vault, 'w1', { action: 'passkeysLoad', files: [{ name: 'a.passkey', data: data(a.text), problem: null }] })).value!
    const id = (await as<PasskeysImported>(vault, 'w1', { action: 'passkeysRun', token: loaded.token, doc: 'd1', entry: null, group: null })).value!.entries[0]
    expect(await as(vault, 'w1', { action: 'passkeyFile', doc: 'd1', entry: id })).toMatchObject({ ok: false, error: 'bad-request' })
    const out = (await forWindow<{ name: string; text: string }>(vault, 'w1', { action: 'passkeyFile', doc: 'd1', entry: id })).value!
    expect(out.name).toBe('example.com-me.passkey')
    expect(JSON.parse(out.text)).toMatchObject({ relyingParty: 'example.com', username: 'me', credentialId: a.id, privateKey: a.key, url: 'https://example.com' })
    const plain = [...db.getDefaultGroup().allEntries()].find((x) => !hasPasskey(x))!
    expect((await forWindow(vault, 'w1', { action: 'passkeyFile', doc: 'd1', entry: plain.uuid.id })).ok).toBe(false)
    // Another window's database: refused.
    expect((await forWindow(vault, 'w2', { action: 'passkeyFile', doc: 'd1', entry: id })).ok).toBe(false)
  })

  it('forgets loaded passkeys when asked, when their window goes, and at Lock All', async () => {
    const { vault } = await setUp()
    const a = await file('example.com', 'me')
    const load = async (): Promise<string> =>
      (await forWindow<PasskeysLoaded>(vault, 'w1', { action: 'passkeysLoad', files: [{ name: 'a.passkey', data: data(a.text), problem: null }] })).value!.token
    const run = (token: string) => as(vault, 'w1', { action: 'passkeysRun', token, doc: 'd1', entry: null, group: null })
    let token = await load()
    expect((await as(vault, 'w2', { action: 'passkeysDrop', token })).ok).toBe(true)
    expect((await as(vault, 'w1', { action: 'passkeysDrop', token })).ok).toBe(true)
    expect((await run(token)).ok).toBe(false)
    token = await load()
    vault.lockAll()
    expect((await forWindow(vault, 'w1', { action: 'passkeysRun', token, doc: 'd1', entry: null, group: null })).ok).toBe(false)
  })

  it('checks the shapes of passkey requests', () => {
    const f = { name: 'a.passkey', data: new ArrayBuffer(4), problem: null }
    expect(checkRequest({ action: 'passkeysLoad', files: [f] })).not.toBeNull()
    expect(checkRequest({ action: 'passkeysLoad', files: [] })).toBeNull()
    expect(checkRequest({ action: 'passkeysLoad', files: [{ ...f, data: new ArrayBuffer(64 * 1024 + 1) }] })).toBeNull()
    expect(checkRequest({ action: 'passkeysLoad', files: [{ ...f, problem: 'key' }] })).toBeNull()
    expect(checkRequest({ action: 'passkeysLoad', files: Array.from({ length: 101 }, () => f) })).toBeNull()
    expect(checkRequest({ action: 'passkeysRun', token: 't', doc: 'd', entry: null, group: null })).not.toBeNull()
    expect(checkRequest({ action: 'passkeysRun', token: 't', doc: 'd', entry: 5, group: null })).toBeNull()
    expect(checkRequest({ action: 'passkeyFile', doc: 'd', entry: 'e' })).not.toBeNull()
  })
})
