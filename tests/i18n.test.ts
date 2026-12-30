import { parseSync } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { dictionaries, formatDecimal, isLanguageSetting, resolveLanguage, setLanguage, t, type Plural, type TextKey } from '../src/shared/i18n'
import { en } from '../src/shared/i18n/en'
import * as K from '../src/renderer/src/kdbx/database'

afterEach(() => setLanguage('en', 'en'))

const names = (s: string): string[] => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
const forms = (m: string | Plural): string[] => (typeof m === 'string' ? [m] : [m.one, m.other])

describe('dictionaries', () => {
  for (const [language, dict] of Object.entries(dictionaries)) {
    it(`${language} has the same texts, placeholders and plurals as English`, () => {
      expect(Object.keys(dict)).toEqual(Object.keys(en))
      for (const key of Object.keys(en) as TextKey[]) {
        const wanted = names(forms(en[key]).join())
        expect(typeof dict[key], key).toBe(typeof en[key])
        for (const s of forms(dict[key])) {
          expect(s.trim(), key).not.toBe('')
          // A form may leave out {n}, never use a value it isn't given.
          expect(wanted, key).toEqual(expect.arrayContaining(names(s)))
        }
        expect(names(forms(dict[key]).join()), key).toEqual(wanted)
      }
    })
  }

  it('French keeps its punctuation on the line', () => {
    for (const m of Object.values(dictionaries.fr)) for (const s of forms(m)) expect(s).not.toMatch(/ [?!:;»]|« /)
  })
})

describe('language', () => {
  it('follows the system, or English when KeeStore lacks its language', () => {
    expect(resolveLanguage('system', 'fr-CA')).toEqual({ language: 'fr', locale: 'fr-CA' })
    expect(resolveLanguage('system', 'de-DE')).toEqual({ language: 'en', locale: 'en' })
    expect(resolveLanguage('system', 'fr_FR').locale).toBe('fr-FR')
    expect(resolveLanguage('system', '')).toEqual({ language: 'en', locale: 'en' })
    expect(resolveLanguage('system', 'fr-!!')).toEqual({ language: 'fr', locale: 'fr' })
  })

  it('a chosen language wins, and keeps the regional formats of the system when they match', () => {
    expect(resolveLanguage('en', 'fr-FR')).toEqual({ language: 'en', locale: 'en' })
    expect(resolveLanguage('en', 'en-GB')).toEqual({ language: 'en', locale: 'en-GB' })
  })

  it('checks the setting', () => {
    expect(['system', 'en', 'fr'].every(isLanguageSetting)).toBe(true)
    expect(['de', '', null, 3, 'toString'].some(isLanguageSetting)).toBe(false)
  })

  it('chooses plurals by the rules of each language', () => {
    expect([0, 1, 2].map((n) => t('count.entries', { n }))).toEqual(['0 entries', '1 entry', '2 entries'])
    setLanguage('fr', 'en')
    expect([0, 1, 2].map((n) => t('count.entries', { n }))).toEqual(['0 entrée', '1 entrée', '2 entrées'])
    expect(t('count.entries', { n: 1_000_000 })).toBe('1000000 entrées')
    expect(formatDecimal(1.25)).toMatch(/^1,[23]$/)
  })

  it('inserts values as they are', () => {
    expect(t('toast.notSaved', { file: '{error} $& $1', error: 'x' })).toBe('{error} $& $1 was not saved: x')
  })
})

describe('what is stored', () => {
  it('names new items in the language, never the fields', async () => {
    setLanguage('fr', 'fr-FR')
    const db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    const e = K.addEntry(db, db.getDefaultGroup())
    expect(K.recycleBin(db)?.name).toBe('Corbeille')
    expect(e.fields.get('Title')).toBe('Nouvelle entrée')
    expect(K.addGroup(db, db.getDefaultGroup()).name).toBe('Nouveau groupe')
    setLanguage('en', 'en')
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    expect(K.recycleBin(back)?.name).toBe('Corbeille')
    expect(K.deletesPermanently(back, K.findEntry(back, e.uuid.id)!)).toBe(false)
  })

  it('names a bin created when needed', () => {
    const db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    K.applyDatabaseSettings(db, { ...K.databaseSettings(db), recycleBinGroup: null })
    setLanguage('fr', 'fr-FR')
    K.removeItem(db, K.addEntry(db, db.getDefaultGroup()))
    expect(K.recycleBin(db)?.name).toBe('Corbeille')
  })
})

/** Names and notations that are the same in every language. */
const SAME = /^(KeeStore|AES-256|ChaCha20|Argon2d|Argon2id|AES-KDF|SHA-\d+|Steam|KDBX.*|https:\/\/|\{USERNAME\}.*|title:|user:|url:|notes:|tag:|pass:|"API key":abc|title:=Gmail|user:=""|s|A–Z|a–z|Ctrl\+|Canvas unavailable|measuring)$/
const ATTRIBUTES = new Set(['title', 'label', 'placeholder', 'aria-label', 'alt', 'suffix', 'subtitle', 'action', 'children'])
const CALLS = new Set(['showToast', 'setError', 'setBenchmark', 'Error'])

const sources = import.meta.glob<string>(['../src/renderer/src/**/*.{ts,tsx}', '../src/main/**/*.ts', '../src/shared/suggestedPresets.ts'], { query: '?raw', import: 'default', eager: true })

interface Node {
  type: string
  [key: string]: unknown
}
const isNode = (v: unknown): v is Node => !!v && typeof (v as Node).type === 'string'
const nameOf = (v: unknown): string => String((v as Node).name ?? (v as Node).value ?? '')

/** Literal texts shown by a file: JSX text, text attributes, menu labels, messages. */
function literals(path: string, source: string): string[] {
  const found: string[] = []
  const note = (text: unknown): void => {
    const s = String(text).trim()
    if (/\p{L}{2,}/u.test(s) && !SAME.test(s)) found.push(s)
  }
  /** The texts an expression can give: literals, both sides of ?: and ||, parts of templates. */
  const texts = (v: unknown): void => {
    if (!isNode(v)) return
    if (v.type === 'Literal' && typeof v.value === 'string') note(v.value)
    else if (v.type === 'TemplateLiteral') {
      for (const q of v.quasis as Node[]) note((q.value as { raw: string }).raw)
      ;(v.expressions as Node[]).forEach(texts)
    } else if (v.type === 'ConditionalExpression') [v.consequent, v.alternate].forEach(texts)
    else if (v.type === 'LogicalExpression') (v.operator === '&&' ? [v.right] : [v.left, v.right]).forEach(texts)
    else if (v.type === 'BinaryExpression' && v.operator === '+') [v.left, v.right].forEach(texts)
    else if (v.type === 'JSXExpressionContainer' || v.type === 'ParenthesizedExpression') texts(v.expression)
  }
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!isNode(v)) return
    if (v.type === 'JSXText') note(v.value)
    else if (v.type === 'JSXElement' || v.type === 'JSXFragment') (v.children as Node[]).filter((c) => c.type === 'JSXExpressionContainer').forEach(texts)
    else if (v.type === 'JSXAttribute' && ATTRIBUTES.has(nameOf(v.name))) texts(v.value)
    else if (v.type === 'Property' && /^(label|message|detail|busy|title)$/.test(nameOf(v.key))) texts(v.value)
    else if (v.type === 'CallExpression' || v.type === 'NewExpression') {
      const fn = nameOf(v.callee)
      const args = v.arguments as Node[]
      if (fn === 'cmd') texts(args[1])
      else if (CALLS.has(fn)) texts(args[0])
      else if (fn === 'copyValue') texts(args[2])
    }
    Object.values(v).forEach(visit)
  }
  visit(parseSync(path, source).program as unknown)
  return found
}

describe('texts left out', () => {
  it('the search for them works', () => {
    const left = literals('x.tsx', "const a = <p title={b ? 'Hello you' : t('ok')}>Some text {c || 'None'}</p>; showToast(`Saved ${d}`); m([{ label: 'Copy' }])")
    expect(left.sort()).toEqual(['Copy', 'Hello you', 'None', 'Saved', 'Some text'])
  })

  it('every text shown goes through the dictionaries', () => {
    const left = Object.entries(sources).flatMap(([f, text]) => literals(f, text).map((s) => `${f}: ${s}`))
    expect(Object.keys(sources).length).toBeGreaterThan(30)
    // EntryTable's column labels are names of texts; the window's title is the app's name; ERR_ codes are Chromium's.
    expect(left.filter((s) => !/EntryTable\.tsx: (files|title|username|password|url|group|modified)$|: ERR_[A-Z_]+$/.test(s))).toEqual([])
  })

  it('every text in the dictionary is used', () => {
    const all = Object.values(sources).join('\n')
    expect(Object.keys(en).filter((k) => !all.includes(`'${k}'`) && !all.includes(`"${k}"`))).toEqual([])
  })
})

describe('duplicating', () => {
  it('names copies of entries and groups in the current language', () => {
    const db = K.createDatabase('Test', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    const group = K.addGroup(db, db.getDefaultGroup())
    group.name = 'G'
    const entry = K.addEntry(db, group)
    entry.fields.set('Title', 'E')
    const names = (): string[] => [(K.duplicateItem(group) as typeof group).name!, K.fieldText(K.duplicateItem(entry) as typeof entry, 'Title')]
    expect(names()).toEqual(['G - Copy', 'E - Copy'])
    setLanguage('fr', 'en')
    expect(names()).toEqual(['G - Copie', 'E - Copie'])
  })
})
