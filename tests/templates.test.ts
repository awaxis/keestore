import * as kdbxweb from 'kdbxweb'
import { beforeEach, describe, expect, it } from 'vitest'
import * as B from '../src/renderer/src/kdbx/browser'
import * as K from '../src/renderer/src/kdbx/database'
import * as Q from '../src/renderer/src/kdbx/search'
import * as T from '../src/renderer/src/kdbx/templates'

let db: K.Kdbx
let group: K.Group
let mail: K.Group

const P = (s: string): kdbxweb.ProtectedValue => kdbxweb.ProtectedValue.fromString(s)
const settings = (patch: Partial<K.DatabaseSettings>): void => K.applyDatabaseSettings(db, { ...K.databaseSettings(db), ...patch })
const entry = (g: K.Group, title: string, fields: Record<string, string | kdbxweb.ProtectedValue> = {}): K.Entry => {
  const e = K.addEntry(db, g)
  e.fields.set('Title', title)
  for (const [k, v] of Object.entries(fields)) e.fields.set(k, v)
  return e
}
/** name:position:type:label */
const meta = (...items: string[]): Record<string, string> =>
  Object.fromEntries([['_etm_template', '1'], ...items.flatMap((i) => { const [k, pos, type, label] = i.split(':'); return [[`_etm_position_${k}`, pos], [`_etm_type_${k}`, type], [`_etm_title_${k}`, label ?? k]] })])
const custom = (e: K.Entry): string[] => K.customFields(e).map((f) => `${f.key}=${f.value}${f.protected ? '*' : ''}`)
const hex = (e: K.Entry): string => Buffer.from(e.uuid.toBytes()).toString('hex').toUpperCase()

async function reload(d: K.Kdbx): Promise<K.Kdbx> {
  return kdbxweb.Kdbx.load(await d.save(), d.credentials)
}

beforeEach(() => {
  db = K.createDatabase('t', 'pw', null, { memoryMiB: 1, iterations: 1, parallelism: 1 })
  group = K.addGroup(db, db.getDefaultGroup())
  group.name = 'Templates'
  mail = K.addGroup(db, db.getDefaultGroup())
  mail.name = 'Mail'
  settings({ templatesGroup: group.uuid.id })
})

describe('templates group', () => {
  it('is none in a new database', () => {
    expect(K.databaseSettings(K.createDatabase('n', 'pw', null, { memoryMiB: 1, iterations: 1, parallelism: 1 })).templatesGroup).toBeNull()
  })

  it.each([3, 4] as const)('is kept in KDBX %i, and can be unset', async (v) => {
    if (v === 3) { db.setVersion(3); db.setKdf(kdbxweb.Consts.KdfId.Aes); db.header.keyEncryptionRounds = 1000 }
    expect(K.databaseSettings(await reload(db)).templatesGroup).toBe(group.uuid.id)
    settings({ templatesGroup: null })
    expect(K.databaseSettings(await reload(db)).templatesGroup).toBeNull()
  })

  it('cannot be the root, the bin or in it, and the setting is left alone', () => {
    const before = db.meta.entryTemplatesGroupChanged
    K.removeItem(db, group)
    expect(K.templatesGroup(db)).toBeUndefined()
    settings({ name: 'x' })
    expect(db.meta.entryTemplatesGroup?.id).toBe(group.uuid.id)
    expect(db.meta.entryTemplatesGroupChanged).toBe(before)
    db.move(group, db.getDefaultGroup())
    expect(K.templatesGroup(db)).toBe(group)
    settings({ templatesGroup: db.getDefaultGroup().uuid.id })
    expect(K.templatesGroup(db)).toBeUndefined()
  })

  it('is none once deleted', () => {
    db.move(group, null)
    expect(T.templateMenu(db)).toBeNull()
  })

  it.each([true, false])('merges: the last choice wins (here: %s)', async (here) => {
    const other = await reload(db)
    const last = here ? db : other
    last.meta.entryTemplatesGroup = new kdbxweb.KdbxUuid(mail.uuid.id)
    last.meta.entryTemplatesGroupChanged = new Date(Date.now() + 60_000)
    await K.mergeFromDisk(db, await other.save())
    expect(K.templatesGroup(db)).toBe(mail)
  })
})

describe('menu', () => {
  const shape = (items = T.templateMenu(db)): unknown => items?.map((i) => ('submenu' in i && i.submenu ? [i.label, shape(i.submenu)] : 'label' in i ? i.label : '-'))

  it('is empty without templates', () => expect(T.templateMenu(db)).toEqual([]))

  it('lists subgroups, then templates, by name, and flattens what is deeper', () => {
    for (const x of ['b', 'A', 'a10', 'a2', 'Q&A']) entry(group, x)
    const sub = K.addGroup(db, group)
    sub.name = 'Sub'
    const deep = K.addGroup(db, sub)
    entry(deep, 'deep')
    entry(sub, 'sub')
    K.addGroup(db, group).name = 'Empty'
    expect(shape()).toEqual([['Sub', ['deep', 'sub']], 'A', 'a2', 'a10', 'b', 'Q&&A'])
  })

  it('leaves out a bin inside the group', () => {
    const bin = K.addGroup(db, group)
    entry(bin, 'gone')
    settings({ recycleBinEnabled: true, recycleBinGroup: bin.uuid.id })
    expect(shape()).toEqual([])
  })

  it('shows 40, or 39 and how many are left', () => {
    for (let i = 0; i < 40; i++) entry(group, `t${i}`)
    expect(T.templateMenu(db)).toHaveLength(40)
    entry(group, 'zz')
    const menu = T.templateMenu(db)!
    expect(menu).toHaveLength(40)
    expect(menu[39]).toEqual({ id: 'more', label: 'More (2 not shown)', enabled: false })
    const sub = K.addGroup(db, group)
    sub.name = 'S'
    for (let i = 0; i < 45; i++) entry(sub, `s${i}`)
    const inner = T.templateMenu(db)![0]
    expect('submenu' in inner && inner.submenu?.length).toBe(40)
    expect(T.templateMenu(db)![39]).toMatchObject({ label: 'More (3 not shown)' })
  })
})

describe('copy of a template', () => {
  it('creates the fields described, in order, with a link', () => {
    const tpl = entry(group, 'Wi-Fi', { z: 'extra', SSID: 'net', ...meta('Key:2:Protected Inline', 'SSID:10:Inline', 'None:1:Inline', 'D:0:Divider', '@exp_date:3:Date Time', 'URL:4:Inline URL') })
    const e = T.addFromTemplate(db, tpl, mail)
    expect(custom(e)).toEqual(['None=', 'Key=*', 'SSID=net', 'z=extra', `_etm_template_uuid=${hex(tpl)}`])
    expect(e.uuid.id).not.toBe(tpl.uuid.id)
    expect(e.parentGroup).toBe(mail)
    expect(custom(tpl)).toContain('_etm_template=1')
    expect(tpl.fields.has('Key')).toBe(false)
  })

  it('hides an existing value whose type is protected, and keeps hidden ones hidden', () => {
    const tpl = entry(group, 'x', { a: 'v', b: P('w'), ...meta('a:0:Protected Popout', 'b:1:Inline') })
    expect(custom(T.addFromTemplate(db, tpl, mail)).slice(0, 2)).toEqual(['a=v*', 'b=w*'])
  })

  it('copies the rest, without history, browser settings and a past expiry', () => {
    const tpl = entry(group, 'x', { Password: P('secret'), Notes: 'n', ...meta() })
    tpl.tags = ['t']
    tpl.history.push(new kdbxweb.KdbxEntry())
    tpl.customData = new Map([['KeePassXC-Browser Settings', { value: '{}' }], ['BrowserHideEntry', { value: 'true' }], ['other', { value: '1' }]])
    tpl.times.expires = true
    tpl.times.expiryTime = new Date(Date.now() - 1000)
    const e = T.addFromTemplate(db, tpl, mail)
    expect([K.fieldText(e, 'Password'), K.fieldText(e, 'Notes'), e.tags, e.history.length, [...e.customData!.keys()], e.times.expires]).toEqual(['secret', 'n', ['t'], 0, ['other'], false])
    expect(tpl.customData.size).toBe(3)
    expect(tpl.times.expires).toBe(true)
    tpl.times.expiryTime = new Date(Date.now() + 86400_000)
    expect(T.addFromTemplate(db, tpl, mail).times.expires).toBe(true)
  })

  it('is a template too inside the templates group', () => {
    const tpl = entry(group, 'x', meta('a:0:Inline'))
    const e = T.addFromTemplate(db, tpl, K.addGroup(db, group))
    expect(T.isTemplate(e)).toBe(true)
    expect(e.fields.has('_etm_template_uuid')).toBe(false)
  })

  it('is a plain copy when the entry describes nothing', () => {
    expect(custom(T.addFromTemplate(db, entry(group, 'x', { a: '1' }), mail))).toEqual(['a=1'])
  })

  it('keeps the link through a save and an edit', async () => {
    const tpl = entry(group, 'x', meta('a:0:Inline'))
    const e = T.addFromTemplate(db, tpl, mail)
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), title: 'new' })
    const d = await reload(db)
    expect(T.templateOf(d, K.findEntry(d, e.uuid.id)!)?.uuid.id).toBe(tpl.uuid.id)
  })
})

describe('layout', () => {
  const run = (tpl: K.Entry, e: K.Entry): string[] =>
    T.arrangeFields(T.templateLayout(tpl), K.customFields(e), (f) => !K.isMetaField(f.key)).map((i) => ('divider' in i ? `-- ${i.divider}` : `${K.customFields(e)[i.index].key}|${i.label ?? ''}`))

  it('orders the fields, with labels and only useful dividers; others follow', () => {
    const tpl = entry(group, 'x', meta('b:1:Inline:Second', 'a:3:Inline:First', 'd1:0:Divider:Top', 'd2:2:Divider:Middle', 'd3:4:Divider:End', 'gone:5:Inline'))
    expect(run(tpl, entry(mail, 'e', { z: '', a: '', b: '' }))).toEqual(['-- Top', 'b|Second', '-- Middle', 'a|First', 'z|'])
    expect(run(tpl, entry(mail, 'e', { z: '', a: '' }))).toEqual(['-- Middle', 'a|First', 'z|'])
  })

  it('does not move a field while its name is typed', () => {
    const layout = T.templateLayout(entry(group, 'x', meta('a:0:Inline')))
    const f = [{ key: 'z', value: '', protected: false }, { key: 'a', value: '', protected: false, typed: true as const }]
    expect(T.arrangeFields(layout, f, () => true)).toEqual([{ index: 0 }, { index: 1 }])
  })

  it('follows the link in lower case or with dashes, and needs a template', () => {
    const tpl = entry(group, 'x', meta())
    const e = entry(mail, 'e', { _etm_template_uuid: hex(tpl).toLowerCase().replace(/^(.{8})/, '$1-') })
    expect(T.templateOf(db, e)).toBe(tpl)
    tpl.fields.delete('_etm_template')
    expect(T.templateOf(db, e)).toBeUndefined()
    for (const bad of ['', 'zz', 'F'.repeat(32)]) {
      e.fields.set('_etm_template_uuid', bad)
      expect(T.templateOf(db, e)).toBeUndefined()
    }
  })

  it('hides again an empty field that was read from a file', async () => {
    const tpl = entry(group, 'x', meta('a:0:Protected Inline', 'b:1:Inline', 'c:2:Protected Inline'))
    const e = T.addFromTemplate(db, tpl, mail)
    e.fields.set('c', 'shown on purpose')
    const d = await reload(db)
    const fields = K.customFields(K.findEntry(d, e.uuid.id)!)
    expect(T.hideSecrets(T.templateLayout(tpl), fields).slice(0, 3).map((f) => f.protected)).toEqual([true, false, false])
  })

  it('hides the fields that describe in a linked entry only', () => {
    expect([T.hidesMeta(entry(group, 'x', meta())), T.hidesMeta(entry(mail, 'x', { _etm_a: '' })), T.hidesMeta(entry(mail, 'x', { _etm_template_uuid: '' }))]).toEqual([false, false, true])
  })
})

describe('making a template', () => {
  const source = (): K.Entry => entry(mail, 'Net', { SSID: 'home', Key: P('k'), otp: P('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ'), KP2A_URL: 'https://a.b' })

  it('copies, describes the custom fields and leaves the entry alone', () => {
    const e = source()
    const before = custom(e)
    const c = T.copyAsTemplate(db, e)!
    expect(custom(e)).toEqual(before)
    expect([c.parentGroup, e.parentGroup]).toEqual([group, mail])
    expect(custom(c).slice(4)).toEqual(['_etm_template=1', '_etm_position_SSID=0', '_etm_title_SSID=SSID', '_etm_type_SSID=Inline', '_etm_position_Key=1', '_etm_title_Key=Key', '_etm_type_Key=Protected Inline'])
    expect(K.fieldText(c, 'SSID')).toBe('home')
  })

  it('converts: moves, with the version before in the history', () => {
    const e = source()
    expect(T.convertToTemplate(db, e)).toBe(e)
    expect([e.parentGroup, T.isTemplate(e), e.history.length, T.isTemplate(e.history[0])]).toEqual([group, true, 1, false])
    expect(T.canBeTemplate(db, e)).toBe(false)
  })

  it('stays in its subgroup', () => {
    const sub = K.addGroup(db, group)
    const e = T.convertToTemplate(db, entry(sub, 'x'))!
    expect(e.parentGroup).toBe(sub)
  })

  it('keeps the layout of the template it was made from, adds the new fields, and is its own template', () => {
    const tpl = entry(group, 'x', { ...meta('a:1:Inline:Label', 'D:0:Divider'), _etm_options_a: '3' })
    const e = T.addFromTemplate(db, tpl, mail)
    e.fields.set('new', P('v'))
    T.convertToTemplate(db, e)
    expect(T.templateLayout(e).map((i) => i.key + '|' + i.label)).toEqual(['D|D', 'a|Label', 'new|new'])
    expect([K.fieldText(e, '_etm_options_a'), e.fields.has('_etm_template_uuid'), K.fieldText(e, '_etm_type_new')]).toEqual(['3', false, 'Protected Inline'])
  })

  it('is refused without a group and in the bin', () => {
    const e = source()
    K.removeItem(db, e)
    expect([T.canBeTemplate(db, e), T.copyAsTemplate(db, e), T.convertToTemplate(db, e)]).toEqual([false, undefined, undefined])
    settings({ templatesGroup: null })
    expect(T.canBeTemplate(db, source())).toBe(false)
  })

  it('comes back as it was: a copy of it has the same fields', () => {
    const t = T.copyAsTemplate(db, source())!
    expect(custom(T.addFromTemplate(db, t, mail)).map((x) => x.split('=')[0])).toEqual(['SSID', 'Key', 'otp', 'KP2A_URL', '_etm_template_uuid'])
  })
})

describe('elsewhere', () => {
  it('is not given to the browser', async () => {
    entry(group, 'x', { URL: 'https://example.com' })
    const ok = entry(mail, 'y', { URL: 'https://example.com' })
    expect((await B.findLogins(db, 'https://example.com', '')).toConfirm).toEqual([ok])
  })

  it('is left out of predefined searches, unless its group is searched, and found by ordinary ones', () => {
    const tpl = entry(group, 'weak one', { Password: P('a') })
    const e = entry(mail, 'weak two', { Password: P('b') })
    expect(Q.conditionCounts(db)['is:weak']).toBe(1)
    expect(Q.searchEntries(db, 'is:weak')).toEqual([e])
    expect(Q.searchEntries(db, 'is:weak', { ...Q.defaultSearchOptions, groupOnly: true }, group)).toEqual([tpl])
    expect(Q.searchEntries(db, 'weak')).toHaveLength(2)
    tpl.times.expires = true
    tpl.times.expiryTime = new Date(0)
    expect(Q.expiredCount(db)).toBe(0)
  })

  it('does not search the fields that describe', () => {
    entry(group, 'x', meta('Number:0:Inline:Card'))
    expect(Q.searchEntries(db, 'Inline')).toEqual([])
    expect(Q.searchEntries(db, '_etm_type_Number:Inline')).toEqual([])
  })
})
