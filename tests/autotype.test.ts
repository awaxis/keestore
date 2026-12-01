import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { autoTypeEnabled, autoTypeSteps, DEFAULT_SEQUENCE, inheritedSequence, parseSequence, sequenceOf } from '../src/renderer/src/kdbx/autotype'
import * as K from '../src/renderer/src/kdbx/database'

let db: K.Kdbx
let parent: K.Group
let group: K.Group
let e: K.Entry

beforeEach(() => {
  db = kdbxweb.Kdbx.create(new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString('x')), 'db')
  parent = db.createGroup(db.getDefaultGroup(), 'parent')
  group = db.createGroup(parent, 'group')
  e = db.createEntry(group)
  e.fields.set('Title', 'My site')
  e.fields.set('UserName', 'joe')
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString('p{TAB}~+w'))
  e.fields.set('URL', 'https://a.example')
  e.fields.set('Pin Code', kdbxweb.ProtectedValue.fromString('1234'))
})
const type = (s: string) => autoTypeSteps(e, s)

describe('sequences', () => {
  it('types the default one, without reading a field as a sequence', async () => {
    expect(await autoTypeSteps(e)).toEqual([{ text: 'joe' }, { key: 'tab' }, { text: 'p{TAB}~+w' }, { key: 'enter' }])
  })

  it('reads fields, keys, repeats, delays, escapes', async () => {
    expect(await type('{title}-{Url}{S:Pin Code}{s:pin code}')).toEqual([{ text: 'My site' }, { text: '-' }, { text: 'https://a.example' }, { text: '1234' }, { text: '1234' }])
    expect(await type('{TAB 2}{delay 500}~{BS}{up}{Down}{LEFT}{RIGHT}{SPACE}{ENTER}')).toEqual([{ key: 'tab' }, { key: 'tab' }, { delay: 500 }, { key: 'enter' }, { key: 'backspace' }, { key: 'up' }, { key: 'down' }, { key: 'left' }, { key: 'right' }, { key: 'space' }, { key: 'enter' }])
    expect(await type('a{+}{^}{%}{~}{(}{)}{{}{}}b')).toEqual([{ text: 'a+^%~(){}b' }])
  })

  it('types a one-time code', async () => {
    await expect(type('{TOTP}')).rejects.toThrow('one-time password')
    e.fields.set('otp', 'JBSWY3DPEHPK3PXP')
    expect(await type('{TOTP}')).toEqual([{ text: expect.stringMatching(/^\d{6}$/) }])
  })

  it.each(['+a', '^c', '%{TAB}', '(a)', '}', '{', '{TAB', '{}', '{F1}', '{CLIPBOARD}', '{DELAY=50}', '{DELAY}', '{TAB 101}', '{TAB -1}', '{USERNAME 2}', '{PASSWORD:1}', '{REF:P@I:00}', '{CMD:/ls/}', '{S:}', '{constructor}', '{toString}', '{S:Nope}', 'a\nb', '{DELAY 60001}', '{TAB 100}'.repeat(21)])(
    'refuses %j',
    async (s) => {
      await expect(type(s)).rejects.toThrow(/^Nothing was typed/)
    }
  )

  it('names what it refuses', async () => {
    await expect(type('{USERNAME}{F5}')).rejects.toThrow('{F5}')
    await expect(type('{S:Nope}')).rejects.toThrow('Nope')
  })

  it('refuses references and line breaks in fields', async () => {
    e.fields.set('UserName', '{REF:U@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}')
    await expect(autoTypeSteps(e)).rejects.toThrow('{USERNAME} is a reference')
    e.fields.set('UserName', 'a\tb')
    await expect(autoTypeSteps(e)).rejects.toThrow('{USERNAME} contains a line break')
  })

  it('leaves out empty fields, and refuses when nothing is left', async () => {
    e.fields.set('UserName', '')
    expect(await autoTypeSteps(e)).toEqual([{ key: 'tab' }, { text: 'p{TAB}~+w' }, { key: 'enter' }])
    await expect(type('{USERNAME}{DELAY 10}')).rejects.toThrow('nothing to type')
  })
})

describe('settings', () => {
  it('inherits the sequence of the nearest group that has one', () => {
    expect(sequenceOf(e)).toBe(DEFAULT_SEQUENCE)
    parent.defaultAutoTypeSeq = '{PASSWORD}'
    expect(sequenceOf(e)).toBe('{PASSWORD}')
    group.defaultAutoTypeSeq = '{TITLE}'
    expect(sequenceOf(e)).toBe('{TITLE}')
    e.autoType.defaultSequence = '{URL}'
    expect([sequenceOf(e), inheritedSequence(e)]).toEqual(['{URL}', '{TITLE}'])
  })

  it('is off for an entry, or for its nearest group that says so', () => {
    expect(autoTypeEnabled(e)).toBe(true)
    parent.enableAutoType = false
    expect(autoTypeEnabled(e)).toBe(false)
    group.enableAutoType = true
    expect(autoTypeEnabled(e)).toBe(true)
    e.autoType.enabled = false
    expect(autoTypeEnabled(e)).toBe(false)
  })

  it('is edited, kept in the history, saved, and restored', async () => {
    e.autoType.items = [{ window: 'W', keystrokeSequence: '{TITLE}' }]
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), autoType: false, autoTypeSeq: '{PASSWORD}' })
    expect([e.history[0].autoType.enabled, e.history[0].autoType.defaultSequence]).toEqual([true, undefined])
    db.setKdf(kdbxweb.Consts.KdfId.Aes)
    const again = await kdbxweb.Kdbx.load(await db.save(), db.credentials)
    const saved = K.findEntry(again, e.uuid.id)!
    expect(saved.autoType).toMatchObject({ enabled: false, defaultSequence: '{PASSWORD}', items: [{ window: 'W', keystrokeSequence: '{TITLE}' }] })
    K.restoreHistory(db, e, 0)
    expect(K.entryDraft(e)).toMatchObject({ autoType: true, autoTypeSeq: '' })
  })

  it('is left as it was by an edit of something else', async () => {
    e.autoType = { enabled: true, obfuscation: 1, defaultSequence: '{URL}', items: [] }
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), title: 'x' })
    expect(e.autoType).toEqual({ enabled: true, obfuscation: 1, defaultSequence: '{URL}', items: [] })
  })
})

describe('placeholders offered', () => {
  it('are all understood', async () => {
    const source = readFileSync('src/renderer/src/components/SequenceEdit.tsx', 'utf8')
    const offered = [...source.matchAll(/item\('(\{[^']+\})'/g)].map((m) => m[1])
    expect(offered.length).toBe(15)
    for (const text of [...offered, ...[...'+^%~(){}'].map((c) => `{${c}}`)]) expect(() => parseSequence(text)).not.toThrow()
  })
})
