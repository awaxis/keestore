import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import * as kdbxweb from 'kdbxweb'
import { describe, expect, it } from 'vitest'
import type { EngineReply, ImportContents, ImportLoaded, ImportSummary } from '../src/shared/engine'
import { checkRequest } from '../src/renderer/src/engine/check'
import { addKdbx, kdbxCounts } from '../src/renderer/src/engine/imports'
import { Vault } from '../src/renderer/src/engine/vault'
import { addEntry, addGroup, createDatabase, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'
import { NeedsPasswordError, readApp, WrongPasswordError } from '../src/renderer/src/kdbx/importApps'
import { KeePassRefused, readKdb, readKdbx, readKeePass1Xml, readKeePass2Xml, xmlRoot } from '../src/renderer/src/kdbx/importKeePass'
import { pushHistory } from '../src/renderer/src/kdbx/itemData'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const buf = (b: Uint8Array | Buffer): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const sha = (...parts: Buffer[]): Buffer => createHash('sha256').update(Buffer.concat(parts)).digest()

// ---------------------------------------------------------------- a KeePass 1.x database, written as KeePass 1.x does

interface KdbGroup {
  id: number
  name: string
  icon: number
  level: number
}
interface KdbEntry {
  group: number
  title: string
  username?: string
  password?: string
  url?: string
  notes?: string
  icon?: number
  created?: Date
  expires?: Date | null
  attachName?: string
  attach?: Buffer
}

const field = (type: number, data: Buffer): Buffer => {
  const head = Buffer.alloc(6)
  head.writeUInt16LE(type, 0)
  head.writeUInt32LE(data.length, 2)
  return Buffer.concat([head, data])
}
const u32 = (n: number): Buffer => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const u16 = (n: number): Buffer => {
  const b = Buffer.alloc(2)
  b.writeUInt16LE(n)
  return b
}
const cstr = (s: string): Buffer => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])])
/** KeePass 1.x's packed date (local time). */
function packed(d: Date | null): Buffer {
  const [y, mo, day, h, mi, s] = d ? [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()] : [2999, 12, 28, 23, 59, 59]
  return Buffer.from([(y >> 6) & 0xff, ((y & 0x3f) << 2) | ((mo >> 2) & 3), ((mo & 3) << 6) | ((day & 31) << 1) | ((h >> 4) & 1), ((h & 15) << 4) | ((mi >> 2) & 15), ((mi & 3) << 6) | (s & 63)])
}
const END = field(0xffff, Buffer.alloc(0))

function kdbFile(groups: KdbGroup[], entries: KdbEntry[], key: { password?: Buffer; keyFile?: Buffer }, flags = 3, rounds = 600): ArrayBuffer {
  const parts: Buffer[] = []
  for (const g of groups) parts.push(field(1, u32(g.id)), field(2, cstr(g.name)), field(7, u32(g.icon)), field(8, u16(g.level)), END)
  for (const e of entries) {
    parts.push(field(1, randomBytes(16)), field(2, u32(e.group)), field(3, u32(e.icon ?? 0)), field(4, cstr(e.title)), field(5, cstr(e.url ?? '')), field(6, cstr(e.username ?? '')), field(7, cstr(e.password ?? '')), field(8, cstr(e.notes ?? '')))
    parts.push(field(9, packed(e.created ?? new Date(2020, 0, 2, 3, 4, 5))), field(10, packed(new Date(2021, 5, 6, 7, 8, 9))), field(11, packed(new Date(2022, 0, 1))), field(12, packed(e.expires ?? null)))
    parts.push(field(13, cstr(e.attachName ?? '')), field(14, e.attach ?? Buffer.alloc(0)), END)
  }
  const content = Buffer.concat(parts)
  const masterSeed = randomBytes(16)
  const iv = randomBytes(16)
  const transformSeed = randomBytes(32)
  // The key file: 32 bytes raw, 64 hex digits, or hashed.
  const fileKey = key.keyFile && (key.keyFile.length === 32 ? key.keyFile : key.keyFile.length === 64 && /^[0-9a-f]+$/i.test(key.keyFile.toString()) ? Buffer.from(key.keyFile.toString(), 'hex') : sha(key.keyFile))
  const composite = key.password && fileKey ? sha(sha(key.password), fileKey) : key.password ? sha(key.password) : fileKey!
  let k = composite
  for (let i = 0; i < rounds; i++) {
    const c = createCipheriv('aes-256-ecb', transformSeed, null).setAutoPadding(false)
    k = Buffer.concat([c.update(k), c.final()])
  }
  const finalKey = sha(masterSeed, sha(k))
  const c = createCipheriv('aes-256-cbc', finalKey, iv)
  const body = Buffer.concat([c.update(content), c.final()])
  const header = Buffer.alloc(124)
  header.writeUInt32LE(0x9aa2d903, 0)
  header.writeUInt32LE(0xb54bfb65, 4)
  header.writeUInt32LE(flags, 8)
  header.writeUInt32LE(0x00030004, 12)
  masterSeed.copy(header, 16)
  iv.copy(header, 32)
  header.writeUInt32LE(groups.length, 48)
  header.writeUInt32LE(entries.length, 52)
  sha(content).copy(header, 56)
  transformSeed.copy(header, 88)
  header.writeUInt32LE(rounds, 120)
  return buf(Buffer.concat([header, body]))
}

const GROUPS: KdbGroup[] = [
  { id: 1, name: 'Internet', icon: 1, level: 0 },
  { id: 2, name: 'Mail', icon: 19, level: 1 },
  { id: 3, name: 'Empty', icon: 48, level: 1 },
  { id: 4, name: 'Bank', icon: 66, level: 0 }
]
const EXPIRES = new Date(2030, 4, 6, 7, 8, 0)
const ENTRIES: KdbEntry[] = [
  { group: 2, title: 'Mailbox', username: 'sam', password: 'kdb-secret-2231', url: 'https://mail.example', notes: 'line 1\nline 2', icon: 19, attachName: 'notes.txt', attach: Buffer.from('hello') },
  { group: 4, title: 'Bank', username: 'me', password: 'pw', expires: EXPIRES },
  // KeePass's own data: left out.
  { group: 1, title: 'Meta-Info', username: 'SYSTEM', url: '$', notes: 'KPX_GROUP_TREE_STATE', attachName: 'bin-stream', attach: Buffer.from([1, 2, 3]) }
]

describe('KeePass 1.x databases (CR-065)', () => {
  it('reads groups, entries, dates and attachments, leaving meta-streams out', async () => {
    const r = await readKdb(kdbFile(GROUPS, ENTRIES, { password: Buffer.from('master') }), 'master', null)
    expect(r.meta).toBe(1)
    expect(r.groups).toEqual([
      { path: ['Internet'], icon: 1 },
      { path: ['Internet', 'Mail'], icon: 19 },
      { path: ['Internet', 'Empty'], icon: 48 },
      { path: ['Bank'], icon: 66 }
    ])
    expect(r.entries).toHaveLength(2)
    const [mail, bank] = r.entries
    expect(mail).toMatchObject({ path: ['Internet', 'Mail'], title: 'Mailbox', username: 'sam', password: 'kdb-secret-2231', url: 'https://mail.example', notes: 'line 1\nline 2', icon: 19, expires: null })
    expect(mail.created).toEqual(new Date(2020, 0, 2, 3, 4, 5))
    expect(mail.modified).toEqual(new Date(2021, 5, 6, 7, 8, 9))
    expect(mail.accessed).toEqual(new Date(2022, 0, 1))
    expect(mail.attachments.map((a) => [a.name, Buffer.from(a.data).toString()])).toEqual([['notes.txt', 'hello']])
    expect(bank).toMatchObject({ path: ['Bank'], expires: EXPIRES, attachments: [] })
  })

  it('opens with a key file, alone or with the password; refuses a wrong key', async () => {
    const hexKey = Buffer.from(randomBytes(32).toString('hex'))
    const anyFile = Buffer.from('any key file, hashed')
    const raw = randomBytes(32)
    for (const keyFile of [hexKey, anyFile, raw]) {
      const alone = kdbFile(GROUPS, ENTRIES, { keyFile })
      expect((await readKdb(alone, null, buf(keyFile))).entries).toHaveLength(2)
      const both = kdbFile(GROUPS, ENTRIES, { password: Buffer.from('pw'), keyFile })
      expect((await readKdb(both, 'pw', buf(keyFile))).entries).toHaveLength(2)
      await expect(readKdb(both, 'pw', null)).rejects.toThrow(WrongPasswordError)
      await expect(readKdb(both, 'other', buf(keyFile))).rejects.toThrow(WrongPasswordError)
    }
  })

  it('accepts a password KeePass stored in Windows-1252', async () => {
    const data = kdbFile(GROUPS, ENTRIES, { password: Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x80]) })
    expect((await readKdb(data, 'café€', null)).entries).toHaveLength(2)
  })

  it('refuses Twofish, other files and damage', async () => {
    await expect(readKdb(kdbFile(GROUPS, ENTRIES, { password: Buffer.from('x') }, 9), 'x', null)).rejects.toMatchObject({ reason: 'twofish' })
    await expect(readKdb(new ArrayBuffer(200), 'x', null)).rejects.toBeInstanceOf(KeePassRefused)
    const cut = kdbFile(GROUPS, ENTRIES, { password: Buffer.from('x') }).slice(0, 130)
    await expect(readKdb(cut, 'x', null)).rejects.toMatchObject({ reason: 'damaged' })
    await expect(readApp('kdb', [{ name: 'a.kdb', data: buf(Buffer.from('<pwlist/>')) }], 'x', '')).rejects.toMatchObject({ reason: 'not-format' })
  })

  it('asks for the key before reading', async () => {
    const data = kdbFile(GROUPS, ENTRIES, { password: Buffer.from('m') })
    await expect(readApp('kdb', [{ name: 'a.kdb', data }], null, '')).rejects.toBeInstanceOf(NeedsPasswordError)
    const r = await readApp('kdb', [{ name: 'a.kdb', data }], 'm', '(no title)')
    expect(r).toMatchObject({ encrypted: true, groups: { length: 4 } })
  })
})

const PWLIST = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pwlist>
<pwentry>
	<group tree="General\\Web">Forums</group>
	<title>Forum</title>
	<username>sam</username>
	<url>https://forum.example</url>
	<password>xml1-secret-5150</password>
	<notes>first&#10;second</notes>
	<uuid>8cba1f8a3cd9d4b4bd5a0e0e00000001</uuid>
	<image>1</image>
	<creationtime>2006-11-10T13:32:12</creationtime>
	<lastmodtime>2007-01-02T03:04:05</lastmodtime>
	<lastaccesstime>2007-01-02T03:04:05</lastaccesstime>
	<expiretime expires="false">2999-12-28T23:59:59</expiretime>
	<attachdesc>a.txt</attachdesc>
	<attachment>aGVsbG8=</attachment>
</pwentry>
<pwentry>
	<group>Bank</group>
	<title>Card</title>
	<password>1234</password>
	<expiretime expires="true">2030-05-06T07:08:00</expiretime>
</pwentry>
</pwlist>`

describe('KeePass XML exports (CR-065)', () => {
  it('reads the KeePass 1.x <pwlist> export', () => {
    expect(xmlRoot(PWLIST)).toBe('pwlist')
    const r = readKeePass1Xml(PWLIST)
    expect(r.groups.map((g) => g.path.join('/'))).toEqual(['General', 'General/Web', 'General/Web/Forums', 'Bank'])
    const [forum, card] = r.entries
    expect(forum).toMatchObject({ path: ['General', 'Web', 'Forums'], title: 'Forum', username: 'sam', password: 'xml1-secret-5150', notes: 'first\nsecond', icon: 1, expires: null })
    expect(forum.created).toEqual(new Date(2006, 10, 10, 13, 32, 12))
    expect(forum.attachments.map((a) => Buffer.from(a.data).toString())).toEqual(['hello'])
    expect(card.expires).toEqual(new Date(2030, 4, 6, 7, 8, 0))
  })

  it('reads a KeePass 2.x XML export as a database, and refuses other XML', async () => {
    const src = createDatabase('Other', 'x', null, fastKdf)
    const g = addGroup(src, src.getDefaultGroup())
    g.name = 'Work'
    const e = addEntry(src, g)
    e.fields.set('Title', 'Server')
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('xml2-secret-7781'))
    const xml = await src.saveXml()
    expect(xmlRoot(xml)).toBe('KeePassFile')
    const db = await readKeePass2Xml(xml)
    expect([...db.getDefaultGroup().allEntries()].map((x) => x.fields.get('Title'))).toContain('Server')
    await expect(readKeePass2Xml('<other/>')).rejects.toMatchObject({ reason: 'not-format' })
    await expect(readApp('keepass-xml', [{ name: 'x.xml', data: buf(Buffer.from('<html/>')) }], null, '')).rejects.toMatchObject({ reason: 'not-format' })
  })
})

describe('KDBX into the open database (CR-065)', () => {
  async function source(): Promise<{ data: ArrayBuffer; ids: string[] }> {
    const src = createDatabase('Other', 'other-pw', null, fastKdf)
    const root = src.getDefaultGroup()
    const work = addGroup(src, root)
    work.name = 'Work'
    const sub = addGroup(src, work)
    sub.name = 'Servers'
    const e = addEntry(src, sub)
    e.fields.set('Title', 'Server')
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('old-pw'))
    pushHistory(e)
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('kdbx-secret-9024'))
    e.binaries.set('id.key', await src.createBinary(new TextEncoder().encode('key').buffer as ArrayBuffer))
    e.times.expires = true
    e.times.expiryTime = new Date('2031-01-01T00:00:00Z')
    const top = addEntry(src, root)
    top.fields.set('Title', 'At the root')
    const gone = addEntry(src, root)
    gone.fields.set('Title', 'Deleted')
    removeItem(src, gone)
    return { data: await saveDatabase(src), ids: [work.uuid.id, sub.uuid.id, e.uuid.id, top.uuid.id] }
  }

  it('copies the tree with new identities, history, attachments and expiry; leaves the Recycle Bin', async () => {
    const { data, ids } = await source()
    await expect(readKdbx(data, 'wrong', null)).rejects.toThrow(WrongPasswordError)
    const src = await readKdbx(data, 'other-pw', null)
    expect(kdbxCounts(src)).toEqual({ entries: 2, groups: 2, deleted: 1 })
    const db = createDatabase('Mine', 'm', null, fastKdf)
    const made = addKdbx(db, db.getDefaultGroup(), 'Imported from other.kdbx', src)
    expect(made).toMatchObject({ groups: 2, duplicates: 0 })
    const copied = [...made.group.allGroupsAndEntries()].filter((x) => x !== made.group)
    expect(copied.map((x) => x.uuid.id).some((id) => ids.includes(id))).toBe(false)
    expect(made.group.groups.map((g) => g.name)).toEqual(['Work'])
    const server = [...made.group.allEntries()].find((x) => x.fields.get('Title') === 'Server')!
    expect(server.parentGroup?.name).toBe('Servers')
    expect((server.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('kdbx-secret-9024')
    expect(server.history).toHaveLength(1)
    expect([...server.binaries.keys()]).toEqual(['id.key'])
    expect(server.times.expiryTime?.toISOString()).toBe('2031-01-01T00:00:00.000Z')
    expect([...made.group.allEntries()].map((x) => x.fields.get('Title'))).not.toContain('Deleted')
    // The same file again: copies, counted as looking like ones already there.
    expect(addKdbx(db, db.getDefaultGroup(), 'again', src).duplicates).toBe(2)
  })
})

describe('vault engine: KeePass imports (CR-065)', () => {
  let seq = 0
  const as = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request }, 'window', client)) as EngineReply & { value?: T }
  const forWindow = async <T = unknown>(vault: Vault, client: string, request: unknown): Promise<EngineReply & { value?: T }> =>
    (await vault.handle({ id: ++seq, request, as: client })) as EngineReply & { value?: T }
  const setUp = async (kind: string, name: string, data: ArrayBuffer): Promise<{ vault: Vault; token: string }> => {
    const vault = new Vault()
    const db = createDatabase('T', 'master', null, fastKdf)
    expect((await as(vault, 'w1', { action: 'open', doc: 'd1', data: await saveDatabase(db), password: 'master', keyFile: null, key: null, name: 'd1', tree: null, keep: false })).ok).toBe(true)
    const loaded = await forWindow<ImportLoaded>(vault, 'w1', { action: 'importLoad', kind, name, files: [{ name, data }] })
    return { vault, token: loaded.value!.token }
  }

  it('imports a .kdb with its key file, keeping empty groups and their icons', async () => {
    const keyFile = randomBytes(32)
    const { vault, token } = await setUp('kdb', 'old.kdb', kdbFile(GROUPS, ENTRIES, { password: Buffer.from('pw'), keyFile }))
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: null, keyFile: null })).value!.state).toBe('needs-password')
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'pw', keyFile: null })).value!.state).toBe('wrong-password')
    const contents = (await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'pw', keyFile: buf(keyFile) })).value!
    expect(contents).toMatchObject({ state: 'ready', entries: 2, groups: 4, kinds: [] })
    const summary = (await as<ImportSummary>(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: null, csv: null })).value!
    expect(summary).toMatchObject({ entries: 2, groups: 4, inClear: false })
    const top = vault.heldDatabase('d1')!.getDefaultGroup().groups.find((g) => g.uuid.id === summary.group)!
    const internet = top.groups.find((g) => g.name === 'Internet')!
    expect(internet.icon).toBe(1)
    expect(internet.groups.map((g) => g.name)).toEqual(['Mail', 'Empty'])
    const mail = internet.groups[0].entries[0]
    expect((mail.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('kdb-secret-2231')
    expect(mail.times.lastAccessTime).toEqual(new Date(2022, 0, 1))
    const bank = top.groups.find((g) => g.name === 'Bank')!.entries[0]
    expect(bank.times.expires).toBe(true)
    expect(bank.times.expiryTime).toEqual(EXPIRES)
  })

  it('imports a KDBX database whole, and a KeePass XML export as a file to delete', async () => {
    const src = createDatabase('Other', 'other-pw', null, fastKdf)
    addEntry(src, src.getDefaultGroup()).fields.set('Title', 'One')
    const { vault, token } = await setUp('kdbx', 'other.kdbx', await saveDatabase(src))
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'other-pw', keyFile: null })).value).toMatchObject({ state: 'ready', entries: 1, groups: 0 })
    expect((await as<ImportSummary>(vault, 'w1', { action: 'importRun', token, doc: 'd1', group: null, csv: null })).value).toMatchObject({ entries: 1, inClear: false })

    const xml = await setUp('keepass-xml', 'export.xml', buf(Buffer.from(PWLIST)))
    expect((await as<ImportContents>(xml.vault, 'w1', { action: 'importRead', token: xml.token, password: null, keyFile: null })).value).toMatchObject({ state: 'ready', entries: 2, groups: 4 })
    expect((await as<ImportSummary>(xml.vault, 'w1', { action: 'importRun', token: xml.token, doc: 'd1', group: null, csv: null })).value).toMatchObject({ entries: 2, inClear: true })
  })

  it('says when a .kdb is encrypted with Twofish', async () => {
    const { vault, token } = await setUp('kdb', 'tf.kdb', kdbFile(GROUPS, ENTRIES, { password: Buffer.from('x') }, 9))
    expect((await as<ImportContents>(vault, 'w1', { action: 'importRead', token, password: 'x', keyFile: null })).value).toMatchObject({ state: 'refused', refusal: 'twofish' })
  })

  it('checks the key file of importRead', () => {
    expect(checkRequest({ action: 'importRead', token: 't', password: null, keyFile: new ArrayBuffer(32) })).not.toBeNull()
    expect(checkRequest({ action: 'importRead', token: 't', password: null, keyFile: 'path' })).toBeNull()
    expect(checkRequest({ action: 'importLoad', kind: 'kdb', name: 'a.kdb', files: [{ name: 'a.kdb', data: new ArrayBuffer(1) }] })).not.toBeNull()
  })
})
