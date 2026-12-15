import * as kdbxweb from 'kdbxweb'
import { describe, expect, it } from 'vitest'
import type { EngineReply, ExportOptions } from '../src/shared/engine'
import { checkRequest } from '../src/renderer/src/engine/check'
import { Vault } from '../src/renderer/src/engine/vault'
import { DEFAULT_CSV_OPTIONS, readTable, rowsToEntries, suggestMapping } from '../src/renderer/src/kdbx/csvImport'
import { addEntry, addGroup, createDatabase, exportKey, removeItem, saveDatabase, type Kdbx } from '../src/renderer/src/kdbx/database'
import { exportCount, toCsv, toKeePass1Xml, toKeePass2Xml } from '../src/renderer/src/kdbx/exportFile'
import { readKeePass1Xml, readKeePass2Xml } from '../src/renderer/src/kdbx/importKeePass'
import { pushHistory } from '../src/renderer/src/kdbx/itemData'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const p = (s: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(s)

async function sample(): Promise<{ db: Kdbx; ids: Record<string, string> }> {
  const db = createDatabase('Vault', 'master', null, fastKdf)
  const root = db.getDefaultGroup()
  const web = addGroup(db, root)
  web.name = 'Web'
  const mail = addGroup(db, web)
  mail.name = 'Mail'
  const a = addEntry(db, mail)
  a.fields.set('Title', 'Mailbox, "main"')
  a.fields.set('UserName', 'sam')
  a.fields.set('Password', p('pw-mail-0451'))
  a.fields.set('URL', 'https://mail.example')
  a.fields.set('Notes', 'line 1\nline 2')
  a.fields.set('PIN', p('9183'))
  a.fields.set('Room', '4B')
  a.fields.set('KP2A_URL', 'https://webmail.example')
  a.fields.set('TimeOtp-Secret-Base32', p('JBSWY3DPEHPK3PXP'))
  a.tags = ['mail', 'work']
  a.times.expires = true
  a.times.expiryTime = new Date('2030-05-06T07:08:00Z')
  a.binaries.set('a.txt', await db.createBinary(new TextEncoder().encode('attached').buffer as ArrayBuffer))
  pushHistory(a)
  a.fields.set('Password', p('pw-mail-0451'))
  const b = addEntry(db, root)
  b.fields.set('Title', 'Bank')
  b.fields.set('Password', p('bank-7781'))
  const gone = addEntry(db, root)
  gone.fields.set('Title', 'Deleted one')
  removeItem(db, gone)
  return { db, ids: { web: web.uuid.id, mail: mail.uuid.id, a: a.uuid.id, b: b.uuid.id, gone: gone.uuid.id } }
}

const all = (o: Partial<ExportOptions> = {}): ExportOptions => ({ format: 'csv', scope: { kind: 'database' }, recycleBin: false, csv: { style: 'keepass', customFields: true, tags: true, expiry: true, urls: true }, ...o })
const bytes = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer

describe('CSV export (CR-066)', () => {
  it('writes KeePassXC columns, quoting what needs it, with the extra columns asked for', async () => {
    const { db } = await sample()
    const csv = toCsv(db, all())
    const [head, ...rows] = csv.split('\r\n')
    const first = rows.find((r) => r.includes('Mailbox'))!
    expect(head).toBe('"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created","Tags","Expires","Additional URLs","PIN","Room"')
    expect(first.startsWith('"Vault/Web/Mail","Mailbox, ""main""","sam","pw-mail-0451","https://mail.example","line 1\nline 2","otpauth://totp/')).toBe(true)
    expect(first).toContain('"mail,work","2030-05-06T07:08:00Z","https://webmail.example","9183","4B"')
    // The Recycle Bin is left out unless asked.
    expect(csv).not.toContain('Deleted one')
    expect(toCsv(db, all({ recycleBin: true }))).toContain('Deleted one')
    expect(toCsv(db, all({ csv: { style: 'keepass', customFields: false, tags: false, expiry: false, urls: false } })).split('\r\n')[0]).toBe('"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"')
  })

  it('writes KeePass 1.x and browser columns', async () => {
    const { db } = await sample()
    expect(toCsv(db, all({ csv: { style: 'keepass1', customFields: true, tags: true, expiry: true, urls: true } })).split('\r\n').slice(0, 3)).toEqual(['"Account","Login Name","Password","Web Site","Comments"', '"Bank","","bank-7781","",""', '"Mailbox, ""main""","sam","pw-mail-0451","https://mail.example","line 1\nline 2"'])
    expect(toCsv(db, all({ csv: { style: 'browser', customFields: false, tags: false, expiry: false, urls: false } })).split('\r\n')[0]).toBe('"name","url","username","password","note"')
  })

  it('exports a group with its subgroups, or entries', async () => {
    const { db, ids } = await sample()
    expect(exportCount(db, all())).toEqual({ entries: 2, groups: 2 })
    expect(exportCount(db, all({ scope: { kind: 'group', group: ids.web } }))).toEqual({ entries: 1, groups: 1 })
    expect(exportCount(db, all({ scope: { kind: 'entries', entries: [ids.b, ids.gone] } }))).toEqual({ entries: 2, groups: 0 })
    expect(() => exportCount(db, all({ scope: { kind: 'group', group: 'AAAAAAAAAAAAAAAAAAAAAA==' } }))).toThrow()
  })

  it('reads back through the CSV import (CR-063)', async () => {
    const { db } = await sample()
    const table = readTable(bytes(toCsv(db, all())), DEFAULT_CSV_OPTIONS)
    expect(table.format).toBe('keepassxc')
    const { entries } = rowsToEntries(table, suggestMapping(table.headers, table.headers!.length), '')
    const mail = entries.find((e) => e.title === 'Mailbox, "main"')!
    expect(mail).toMatchObject({ path: ['Web', 'Mail'], username: 'sam', password: 'pw-mail-0451', notes: 'line 1\nline 2' })
    expect(mail.fields.some((f) => f.key === 'PIN' && f.value === '9183')).toBe(true)
  })
})

describe('XML export (CR-066)', () => {
  it('writes the KeePass 1.x <pwlist>, which the import reads back (CR-065)', async () => {
    const { db } = await sample()
    const xml = toKeePass1Xml(db, all({ format: 'xml1', csv: null }))
    const back = readKeePass1Xml(xml)
    expect(back.entries.map((e) => e.title)).toEqual(['Bank', 'Mailbox, "main"'])
    expect(back.entries[1]).toMatchObject({ path: ['Web', 'Mail'], password: 'pw-mail-0451', notes: 'line 1\nline 2', expires: new Date('2030-05-06T07:08:00Z') })
    expect(back.entries[0].path).toEqual(['Vault'])
  })

  it('writes KeePass 2.x XML of the scope only, with history, attachments and UUIDs', async () => {
    const { db, ids } = await sample()
    const xml = await toKeePass2Xml(db, all({ format: 'xml2', csv: null, scope: { kind: 'group', group: ids.web } }))
    expect(xml).toContain('pw-mail-0451')
    const back = await readKeePass2Xml(xml)
    expect(back.getDefaultGroup().name).toBe('Web')
    const entries = [...back.getDefaultGroup().allEntries()]
    expect(entries.map((e) => e.uuid.id)).toEqual([ids.a])
    expect(entries[0].history).toHaveLength(1)
    expect([...entries[0].binaries.keys()]).toEqual(['a.txt'])
    // The open database is not changed.
    expect(db.getDefaultGroup().name).toBe('Vault')
    const whole = await readKeePass2Xml(await toKeePass2Xml(db, all({ format: 'xml2', csv: null })))
    expect([...whole.getDefaultGroup().allEntries()].map((e) => e.fields.get('Title'))).toEqual(['Bank', 'Mailbox, "main"'])
    const picked = await readKeePass2Xml(await toKeePass2Xml(db, all({ format: 'xml2', csv: null, scope: { kind: 'entries', entries: [ids.a] } })))
    expect(picked.getDefaultGroup().groups.map((g) => g.name)).toEqual(['Web'])
    expect([...picked.getDefaultGroup().allEntries()]).toHaveLength(1)
  })
})

describe('vault engine: exports (CR-066)', () => {
  let seq = 0
  const as = async <T = unknown>(vault: Vault, request: unknown): Promise<EngineReply & { value?: T }> => (await vault.handle({ id: ++seq, request }, 'window', 'w1')) as EngineReply & { value?: T }
  const main = async <T = unknown>(vault: Vault, request: unknown): Promise<EngineReply & { value?: T }> => (await vault.handle({ id: ++seq, request, as: 'w1' })) as EngineReply & { value?: T }

  async function opened(): Promise<{ vault: Vault; ids: Record<string, string>; db: Kdbx }> {
    const { db, ids } = await sample()
    const vault = new Vault()
    expect((await as(vault, { action: 'open', doc: 'd1', data: await saveDatabase(db), password: 'master', keyFile: null, key: null, name: 'd1', tree: null, keep: false })).ok).toBe(true)
    return { vault, ids, db: vault.heldDatabase('d1')! }
  }

  it('counts for the window; gives the file, checks the key and keeps the password for the main process only', async () => {
    const { vault, db } = await opened()
    expect((await as(vault, { action: 'exportCount', doc: 'd1', options: all() })).value).toEqual({ entries: 2, groups: 2 })
    for (const request of [
      { action: 'exportData', doc: 'd1', options: all() },
      { action: 'checkKey', doc: 'd1', password: 'master', keyFile: null, key: null },
      { action: 'exportKept', doc: 'd1', file: 'x.zip', path: '/x.zip', password: 'zip-pw' }
    ])
      expect(await as(vault, request)).toMatchObject({ ok: false, error: 'bad-request' })
    const made = (await main<{ data: ArrayBuffer; entries: number }>(vault, { action: 'exportData', doc: 'd1', options: all() })).value!
    expect(made.entries).toBe(2)
    expect(new TextDecoder().decode(made.data)).toContain('pw-mail-0451')
    expect((await main(vault, { action: 'checkKey', doc: 'd1', password: 'master', keyFile: null, key: null })).value).toBe(true)
    expect((await main(vault, { action: 'checkKey', doc: 'd1', password: 'other', keyFile: null, key: null })).value).toBe(false)
    expect((await main(vault, { action: 'checkKey', doc: 'd1', password: null, keyFile: null, key: exportKey(db) })).value).toBe(true)
    const kept = (await main<string>(vault, { action: 'exportKept', doc: 'd1', file: 'Vault export.zip', path: '/tmp/Vault export.zip', password: 'zip-pw-1' })).value!
    const entry = db.getDefaultGroup().entries.find((e) => e.uuid.id === kept)!
    expect(entry.fields.get('Title')).toMatch(/^Export password — Vault export\.zip — /)
    expect((entry.fields.get('Password') as kdbxweb.ProtectedValue).getText()).toBe('zip-pw-1')
    expect(entry.fields.get('Notes')).toContain('/tmp/Vault export.zip')
    expect((await as<{ undo: string | null }>(vault, { action: 'undoLabels', doc: 'd1' })).value!.undo).toBe('Keep Export Password')
  })

  it('checks the shapes of export requests', () => {
    expect(checkRequest({ action: 'exportCount', doc: 'd', options: all() })).not.toBeNull()
    expect(checkRequest({ action: 'exportCount', doc: 'd', options: { ...all(), format: 'pdf' } })).toBeNull()
    expect(checkRequest({ action: 'exportCount', doc: 'd', options: { ...all(), scope: { kind: 'group' } } })).toBeNull()
    expect(checkRequest({ action: 'exportCount', doc: 'd', options: { ...all(), csv: { style: 'keepass' } } })).toBeNull()
  })
})
