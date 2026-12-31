import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import type { DocInfo, EngineReply, EntryMenuFacts, EntryRow, EntryView, ItemInfo, MadeRef, RefSource, ShareRefView, TextView } from '../src/shared/engine'
import { Vault } from '../src/renderer/src/engine/vault'
import { autoTypeSteps } from '../src/renderer/src/kdbx/autotype'
import { addLogin, findLogins, loginJson, updateLogin } from '../src/renderer/src/kdbx/browser'
import { addEntry, addGroup, createDatabase, fieldText, isProtected, removeItem, saveDatabase, type Entry, type Kdbx } from '../src/renderer/src/kdbx/database'
import { FieldRefs, hasReference, referenceTo } from '../src/renderer/src/kdbx/fieldRefs'
import { readRegister, register } from '../src/renderer/src/kdbx/passkey'
import { buildShare, shareRefs } from '../src/renderer/src/kdbx/share'
import { setGroupShareExclude, setShareExclude } from '../src/renderer/src/kdbx/shareExclude'
import { searchEntries, defaultSearchOptions } from '../src/renderer/src/kdbx/search'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const SECRET = 'pw-main-4471'
const p = (s: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(s)

function make(db: Kdbx, fields: Record<string, string | kdbxweb.ProtectedValue>, group = db.getDefaultGroup()): Entry {
  const e = addEntry(db, group)
  for (const [k, v] of Object.entries(fields)) e.fields.set(k, v)
  return e
}

function sample(): { db: Kdbx; main: Entry } {
  const db = createDatabase('Refs', 'master', null, fastKdf)
  const main = make(db, { Title: 'Main account', UserName: 'sam', Password: p(SECRET), URL: 'https://main.example.com', Notes: 'Shared by all', Badge: 'B-77' })
  return { db, main }
}
const read = (db: Kdbx, text: string) => new FieldRefs(db).read(make(db, { Title: 'reader', X: text }), 'X')

describe('field references: resolving (CR-068)', () => {
  it('writes a reference as KeePass does', () => {
    const { main } = sample()
    expect(referenceTo(main, 'Password')).toMatch(/^\{REF:P@I:[0-9A-F]{32}\}$/)
    expect(referenceTo(main, 'URL')).toMatch(/^\{REF:A@I:/)
  })

  it('reads each field, found by its UUID in any case or with dashes', () => {
    const { db, main } = sample()
    const id = referenceTo(main, 'Title').slice(9, -1)
    for (const [w, value] of [['T', 'Main account'], ['U', 'sam'], ['P', SECRET], ['A', 'https://main.example.com'], ['N', 'Shared by all'], ['I', id]]) {
      expect(read(db, `{REF:${w}@I:${id}}`).text).toBe(value)
      expect(read(db, `{ref:${w.toLowerCase()}@i:${id.toLowerCase()}}`).text).toBe(value)
    }
    expect(read(db, `{REF:U@I:${id.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')}}`).text).toBe('sam')
  })

  it('searches each field: the whole text first, then in another case, then inside', () => {
    const { db } = sample()
    for (const where of ['T@T:Main account', 'T@T:MAIN ACCOUNT', 'T@T:n acc', 'T@U:sam', `T@P:${SECRET}`, 'T@A:main.example', 'T@N:shared', 'T@O:b-77']) expect(read(db, `{REF:${where}}`).text).toBe('Main account')
    make(db, { Title: 'Main', UserName: 'whole' })
    expect(read(db, '{REF:U@T:Main}').text).toBe('whole')
    expect(read(db, '{REF:U@T:mai}').text).toBe('sam')
  })

  it('mixes with text, and follows references inside references', () => {
    const { db, main } = sample()
    make(db, { Title: 'Middle', UserName: `${referenceTo(main, 'UserName')}@corp` })
    expect(read(db, 'x-{REF:U@T:Middle}-{REF:T@T:Main account}')).toMatchObject({ text: 'x-sam@corp-Main account', secret: false, unresolved: false })
  })

  it('leaves what it cannot find as it is written', () => {
    const { db, main } = sample()
    for (const text of ['{REF:P@I:00}', '{REF:P@T:nobody}', '{REF:P@T:}', '{REF:X@I:00}', '{REF:P@I']) expect(read(db, text)).toMatchObject({ text, unresolved: true, secret: false, entries: [] })
    expect(read(db, `${referenceTo(main, 'UserName')} {REF:P@T:nobody}`)).toMatchObject({ text: 'sam {REF:P@T:nobody}', unresolved: true })
    removeItem(db, main)
    expect(read(db, referenceTo(main, 'UserName')).unresolved).toBe(true)
  })

  it('stops at loops, at 10 levels, and at references made to grow without end', () => {
    const { db } = sample()
    const a = make(db, { Title: 'A', UserName: '{REF:U@T:B1}' })
    make(db, { Title: 'B1', UserName: '{REF:U@T:A}' })
    const own = make(db, { Title: 'Own' })
    own.fields.set('UserName', referenceTo(own, 'UserName'))
    const refs = new FieldRefs(db)
    expect(refs.read(a, 'UserName')).toMatchObject({ text: '{REF:U@T:B1}', unresolved: true })
    expect(refs.read(own, 'UserName').unresolved).toBe(true)
    for (let i = 0; i < 12; i++) make(db, { Title: `level-${i}-`, UserName: i === 11 ? 'end' : `{REF:U@T:level-${i + 1}-}`, Notes: 'n'.repeat(1000) + (i === 11 ? '' : `{REF:N@T:level-${i + 1}-}`.repeat(9)) })
    expect(read(db, '{REF:U@T:level-6-}').text).toBe('end')
    expect(read(db, '{REF:U@T:level-0-}').unresolved).toBe(true)
    const started = Date.now()
    expect(read(db, '{REF:N@T:level-3-}').unresolved).toBe(true)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('says a value is a secret whatever field brings it, and shows its reference instead', () => {
    const { db, main } = sample()
    make(db, { Title: 'Hop', Notes: referenceTo(main, 'Password') })
    const e = make(db, { Title: 'Leaky', UserName: '{REF:N@T:Hop}' })
    const refs = new FieldRefs(db)
    expect(refs.read(e, 'UserName')).toMatchObject({ text: SECRET, secret: true })
    expect(refs.shown(e, 'UserName')).toBe('{REF:N@T:Hop}')
  })

  it('searches the text as it is written, and never calls a reference weak', () => {
    const { db } = sample()
    const e = make(db, { Title: 'Shop', UserName: '{REF:U@T:Main account}', Password: p('{REF:P@T:Main account}') })
    expect(searchEntries(db, 'user:sam', defaultSearchOptions)).not.toContain(e)
    expect(searchEntries(db, 'is:weak', defaultSearchOptions)).not.toContain(e)
  })
})

describe('field references: making one', () => {
  it('finds back the entry it was made from, by each field', () => {
    const { db, main } = sample()
    const refs = new FieldRefs(db)
    for (const by of [null, 'Title', 'UserName', 'URL', 'Notes']) {
      const made = refs.make(main, 'URL', by)
      expect(made).toMatchObject({ problem: null })
      expect(read(db, made.text).text, made.text).toBe('https://main.example.com')
    }
  })

  it('says when the text is held by others, or can’t stand in a reference', () => {
    const { db, main } = sample()
    make(db, { Title: 'Old main account' })
    const odd = make(db, { Title: 'a}b', UserName: '{REF:U@T:x}', Notes: 'two\nlines', URL: ' ' })
    const refs = new FieldRefs(db)
    expect(refs.make(main, 'Password', 'Title')).toEqual({ text: '{REF:P@T:Main account}', problem: 'several' })
    // Protected: its text would be readable in the reference.
    main.fields.set('UserName', p('sam'))
    for (const by of ['Password', 'UserName']) expect(refs.make(main, 'Title', by)).toEqual({ text: '', problem: 'secret' })
    for (const [by, problem] of [['Title', 'unusable'], ['UserName', 'unusable'], ['Notes', 'unusable'], ['URL', 'empty'], ['Password', 'empty']]) expect(refs.make(odd, 'Title', by)).toEqual({ text: '', problem })
  })
})

describe('field references: where values are used', () => {
  it('types them, and a one-time code whose secret is one', async () => {
    const { db, main } = sample()
    const e = make(db, { Title: 'Shop', UserName: referenceTo(main, 'UserName'), Password: p(referenceTo(main, 'Password')), 'TOTP Seed': '{REF:N@T:Seed}' })
    make(db, { Title: 'Seed', Notes: 'JBSWY3DPEHPK3PXP' })
    const refs = new FieldRefs(db)
    expect(await autoTypeSteps(e, undefined, refs)).toEqual([{ text: 'sam' }, { key: 'tab' }, { text: SECRET }, { key: 'enter' }])
    expect(await autoTypeSteps(e, '{TOTP}', refs)).toEqual([{ text: expect.stringMatching(/^\d{6}$/) }])
    e.fields.set('UserName', '{REF:U@T:nobody}')
    await expect(autoTypeSteps(e, undefined, refs)).rejects.toThrow('{USERNAME} is a reference')
  })

  it('gives them to the browser, found by a URL that is one', async () => {
    const { db, main } = sample()
    const e = make(db, { Title: 'Shop', UserName: referenceTo(main, 'UserName'), Password: p(referenceTo(main, 'Password')), URL: referenceTo(main, 'URL') })
    const found = await findLogins(db, 'https://main.example.com/login', '')
    expect(found.toConfirm).toContain(e)
    expect(await loginJson(e, new FieldRefs(db))).toMatchObject({ login: 'sam', password: SECRET })
  })

  it('keeps the reference of a value the browser did not change', () => {
    const { db, main } = sample()
    const e = make(db, { Title: 'Shop', UserName: referenceTo(main, 'UserName'), Password: p(referenceTo(main, 'Password')) })
    expect(updateLogin(e, 'sam', SECRET, new FieldRefs(db))).toBe(false)
    expect(updateLogin(e, 'sam', 'changed', new FieldRefs(db))).toBe(true)
    expect(fieldText(e, 'UserName')).toBe(referenceTo(main, 'UserName'))
    expect(fieldText(e, 'Password')).toBe('changed')
  })

  it('never lets a site write a reference', async () => {
    const { db } = sample()
    const steal = '{REF:P@T:Main account}'
    const saved = addLogin(db, { url: `https://evil.test/?${steal}`, login: 'x', password: 'y' })
    const req = readRegister(
      {
        rp: { id: 'evil.test', name: steal },
        user: { id: 'dXNlcg', name: steal, displayName: steal },
        challenge: 'Y2hhbGxlbmdlY2hhbGxlbmdl',
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }]
      },
      'https://evil.test'
    )
    const { entry } = await register(db, req, { group: db.getDefaultGroup() })
    for (const e of [saved, entry]) for (const key of e.fields.keys()) expect(hasReference(fieldText(e, key)), key).toBe(false)
    expect(JSON.stringify(await loginJson(entry, new FieldRefs(db)))).not.toContain(SECRET)
  })
})

describe('field references: shares', () => {
  const KEY = new Uint8Array(32).fill(7)
  const share = (db: Kdbx, items: Parameters<typeof buildShare>[1], exclude?: { fields: string[]; files: string[] }): Entry[] => [
    ...buildShare(db, items, { title: 'S', attachments: false, ...(exclude ? { exclude } : {}) }, KEY.slice().buffer, '').db.getDefaultGroup().allEntries()
  ]

  it('sends values, protected when they are secrets, and says where they come from', () => {
    const { db, main } = sample()
    const e = make(db, { Title: 'Shop', UserName: referenceTo(main, 'UserName'), Password: p(referenceTo(main, 'Password')), Notes: referenceTo(main, 'Password'), Other: '{REF:P@T:nobody}' })
    const [copy] = share(db, [e])
    expect(fieldText(copy, 'UserName')).toBe('sam')
    expect(fieldText(copy, 'Password')).toBe(SECRET)
    expect(isProtected(copy, 'Notes')).toBe(true)
    expect(shareRefs(db, [e])).toEqual([
      ...['UserName', 'Password', 'Notes'].map((field) => ({ title: 'Shop', field, state: 'sent', source: 'Main account' })),
      { title: 'Shop', field: 'Other', state: 'unresolved', source: '' }
    ])
    // Its own copy keeps the reference.
    expect(fieldText(e, 'UserName')).toBe(referenceTo(main, 'UserName'))
    // Both shared: nothing comes from outside; the values are still sent, as the copies have other UUIDs.
    expect(shareRefs(db, [e, main]).filter((r) => r.state === 'sent')).toEqual([])
    expect(share(db, [e, main]).map((x) => fieldText(x, 'UserName'))).toEqual(['sam', 'sam'])
    // A field left out of the share isn't named.
    expect(shareRefs(db, [e], { fields: ['Password', 'Notes', 'Other'], files: [] }).map((r) => r.field)).toEqual(['UserName'])
  })

  it('never brings back what the source, or its group, keeps out of shares', () => {
    const { db, main } = sample()
    const e = make(db, { Title: 'Shop', Notes: referenceTo(main, 'Password') })
    setShareExclude(main, { fields: ['Password'], files: [] })
    expect(shareRefs(db, [e])).toEqual([{ title: 'Shop', field: 'Notes', state: 'excluded', source: 'Main account' }])
    expect(fieldText(share(db, [e])[0], 'Notes')).toBe('')
    setShareExclude(main, { fields: [], files: [] })
    setGroupShareExclude(db.getDefaultGroup(), ['Password'])
    expect(fieldText(share(db, [e])[0], 'Notes')).toBe('')
    setGroupShareExclude(db.getDefaultGroup(), [])
    // Its own password, left out in the Share dialog.
    e.fields.set('Password', p('own-pw-1'))
    e.fields.set('Notes', referenceTo(e, 'Password'))
    expect(fieldText(share(db, [e], { fields: ['Password'], files: [] })[0], 'Notes')).toBe('')
  })
})

describe('field references: what the window gets', () => {
  async function opened() {
    const { db, main } = sample()
    const group = addGroup(db, db.getDefaultGroup())
    const shop = make(db, { Title: 'Shop', UserName: referenceTo(main, 'UserName'), Password: p(referenceTo(main, 'Password')), URL: referenceTo(main, 'Password') }, group)
    const odd = make(db, { Title: referenceTo(main, 'Password'), Notes: '{REF:N@T:nobody}' })
    const vault = new Vault()
    const sent: string[] = []
    let id = 0
    const ask = async <T>(request: Record<string, unknown>): Promise<T> => {
      const reply = (await vault.handle({ id: ++id, request })) as EngineReply & { value?: T }
      expect(reply.ok, JSON.stringify(reply)).toBe(true)
      if (request.action !== 'reveal' && request.action !== 'forClipboard') sent.push(JSON.stringify(reply))
      return reply.value as T
    }
    const data = await saveDatabase(db)
    const doc = (await ask<DocInfo>({ action: 'open', doc: 'refs', data, password: 'master', keyFile: null, key: null, name: 'Refs.kdbx', tree: null, keep: false })).doc
    return { ask, sent, doc, main: main.uuid.id, shop: shop.uuid.id, odd: odd.uuid.id, group: group.uuid.id }
  }

  it('resolves for the list and the inspector, and hides a secret a plain field brings', async () => {
    const o = await opened()
    const view = await o.ask<EntryView>({ action: 'entry', doc: o.doc, entry: o.shop })
    const ref = { id: o.main, title: 'Main account' }
    expect(view.username).toEqual({ value: 'sam', hidden: false, filled: true, ref })
    expect(view.password).toEqual({ value: '', hidden: true, filled: true, ref })
    expect(view.url).toEqual({ value: '', hidden: true, filled: true, ref })
    const odd = await o.ask<EntryView>({ action: 'entry', doc: o.doc, entry: o.odd })
    expect(odd.title.value).toMatch(/^\{REF:P@I/)
    expect(odd.notes).toEqual({ value: '{REF:N@T:nobody}', hidden: false, filled: true, ref: 'unresolved' })
    const [row] = await o.ask<EntryRow[]>({ action: 'rows', doc: o.doc, group: null, ids: [o.shop] })
    expect(row.userName).toBe('sam')
    await o.ask<ItemInfo[]>({ action: 'itemsInfo', doc: o.doc, kind: 'entry', ids: [o.odd, o.shop] })
    await o.ask<EntryMenuFacts>({ action: 'entryMenu', doc: o.doc, ids: [o.shop], tag: null })
    await o.ask<ShareRefView[]>({ action: 'shareRefs', doc: o.doc, kind: 'entry', ids: [o.odd, o.shop], exclude: null })
    await o.ask({ action: 'panelSearch', docs: [{ doc: o.doc, name: 'Refs' }], query: 'shop', options: defaultSearchOptions, window: null, byTitle: false })
    expect(o.sent.join('\n')).not.toContain(SECRET)
    expect(await o.ask({ action: 'reveal', doc: o.doc, entry: o.shop, field: 'Password', version: null })).toBe(SECRET)
  })

  it('lists the entries to refer to, and never makes a reference that holds a secret', async () => {
    const o = await opened()
    const list = await o.ask<RefSource[]>({ action: 'refSources', doc: o.doc, except: o.shop })
    expect(list.map((x) => x.id)).toEqual([o.main, o.odd])
    expect(list[0]).toMatchObject({ title: 'Main account', userName: 'sam', notes: 'Shared by all' })
    const make = { action: 'refMake', doc: o.doc, entry: o.main, field: 'UserName' }
    expect(await o.ask<MadeRef>({ ...make, by: 'Title' })).toEqual({ text: '{REF:U@T:Main account}', problem: null })
    await expect(o.ask<MadeRef>({ ...make, by: 'Password' })).rejects.toThrow()
    const preview = (text: string, field = 'Notes') => o.ask<TextView>({ action: 'refPreview', doc: o.doc, entry: o.shop, field, text })
    expect(await preview('I am {REF:U@T:Main account}')).toEqual({ value: 'I am sam', hidden: false, filled: true })
    expect(await preview('{REF:P@T:Main account}')).toEqual({ value: '', hidden: true, filled: true })
    expect(await preview('{REF:P@T:nobody}')).toMatchObject({ ref: 'unresolved' })
    // To itself, while it is typed.
    expect(await preview(`{REF:N@I:${Buffer.from(o.shop, 'base64').toString('hex')}}`)).toMatchObject({ ref: 'unresolved' })
    expect(o.sent.join('\n')).not.toContain(SECRET)
  })

  it('counts the entries that refer to what is deleted, and offers references outside the bin only', async () => {
    const o = await opened()
    const count = (kind: string, ids: string[]) => o.ask<number>({ action: 'referrers', doc: o.doc, kind, ids })
    expect(await count('entry', [o.main])).toBe(2)
    expect(await count('entry', [o.main, o.odd])).toBe(1)
    expect(await count('entry', [o.shop])).toBe(0)
    expect(await count('group', [o.group])).toBe(0)
    const facts = async () => (await o.ask<EntryMenuFacts>({ action: 'entryMenu', doc: o.doc, ids: [o.main], tag: null })).one
    expect((await facts())?.reference?.Password).toMatch(/^\{REF:P@I:[0-9A-F]{32}\}$/)
    await o.ask({ action: 'delete', doc: o.doc, kind: 'entry', ids: [o.main] })
    expect((await facts())?.reference).toBeNull()
    expect(await count('entry', [o.main])).toBe(0)
  })
})
