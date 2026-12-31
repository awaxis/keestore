import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/shared/api'
import * as kdbxweb from 'kdbxweb'
import { addEntry, createDatabase } from '../src/renderer/src/kdbx/database'
import { FieldRefs } from '../src/renderer/src/kdbx/fieldRefs'
import { entryActions, entryTotpCode, MAX_RESULTS, panelChips, searchAll, type PanelDoc } from '../src/renderer/src/kdbx/panel'
import { defaultSearchOptions, pinSearch } from '../src/renderer/src/kdbx/search'
import {
  acceleratorOf,
  defaultPanelShortcut,
  isReservedShortcut,
  keyCommand,
  sanitizePanelRequest,
  sanitizeShortcut,
  sanitizeTotp,
  sanitizeTypeRequest,
  shortcutLabel
} from '../src/shared/panel'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const iconUrl = (): string => 'data:image/png;base64,AA=='

function database(name: string, entries: { fields: Record<string, string>; tags?: string[]; group?: string }[]): kdbxweb.Kdbx {
  const db = createDatabase(name, 'pw', null, fastKdf)
  const root = db.getDefaultGroup()
  const groups = new Map<string, kdbxweb.KdbxGroup>()
  for (const { fields, tags = [], group } of entries) {
    let parent = root
    if (group) {
      parent = groups.get(group) ?? db.createGroup(root, group)
      groups.set(group, parent)
    }
    const e = addEntry(db, parent)
    for (const [k, v] of Object.entries(fields)) e.fields.set(k, k === 'Password' ? kdbxweb.ProtectedValue.fromString(v) : v)
    e.tags = tags
  }
  return db
}

const work = (): PanelDoc => ({
  id: 'd1',
  name: 'Work.kdbx',
  db: database('Work', [
    { fields: { Title: 'GitHub', UserName: 'alice', Password: 'secret-1', URL: 'https://github.com' }, tags: ['dev'], group: 'Code' },
    { fields: { Title: 'My Git server', UserName: 'admin', Password: 'secret-2', URL: 'ssh://git.example.com' }, tags: ['dev', 'ops'] },
    { fields: { Title: 'Notes about git', Notes: 'nothing to type' } }
  ])
})

const home = (): PanelDoc => ({
  id: 'd2',
  name: 'Home.kdbx',
  db: database('Home', [{ fields: { Title: 'Bank', UserName: 'alice', Password: 'abc' }, tags: ['Dev', 'money'] }])
})

describe('panel search', () => {
  it('finds nothing for an empty search', () => {
    expect(searchAll([work()], '  ', defaultSearchOptions, iconUrl)).toEqual({ results: [], error: null })
  })

  it('puts titles starting with the search first, and never sends a password', () => {
    const { results, error } = searchAll([work()], 'git', defaultSearchOptions, iconUrl)
    expect(error).toBeNull()
    expect(results.map((r) => r.title)).toEqual(['GitHub', 'My Git server', 'Notes about git'])
    expect(results[0]).toMatchObject({ doc: 'd1', user: 'alice', group: 'Code', database: '', icon: 0, customIcon: null })
    expect(JSON.stringify(results)).not.toContain('secret')
  })

  it('gives the whole group path of a result (CR-027)', () => {
    const db = createDatabase('Deep', 'pw', null, fastKdf)
    const servers = db.createGroup(db.createGroup(db.getDefaultGroup(), 'IT'), 'Servers')
    addEntry(db, servers).fields.set('Title', 'Router')
    const { results } = searchAll([{ ...work(), db }], 'router', defaultSearchOptions, iconUrl)
    expect(results[0].group).toBe('IT \u203A Servers')
  })

  it('searches every unlocked database and names them', () => {
    const { results } = searchAll([work(), home()], 'alice', defaultSearchOptions, iconUrl)
    expect(results.map((r) => [r.title, r.database])).toEqual([
      ['GitHub', 'Work.kdbx'],
      ['Bank', 'Home.kdbx']
    ])
  })

  it('reports a bad search instead of results', () => {
    const { results, error } = searchAll([work()], '(', { ...defaultSearchOptions, regex: true }, iconUrl)
    expect(results).toEqual([])
    expect(error).toBeTruthy()
  })

  it('runs a pinned search with its own options', () => {
    const doc = work()
    pinSearch(doc.db, 'G.T', { ...defaultSearchOptions, regex: true })
    expect(searchAll([doc], 'G.T', defaultSearchOptions, iconUrl).results.length).toBe(3)
    expect(searchAll([doc], 'G.T', defaultSearchOptions, iconUrl).error).toBeNull()
  })

  it('shows at most MAX_RESULTS entries', () => {
    const many = database('Many', Array.from({ length: MAX_RESULTS + 5 }, (_, i) => ({ fields: { Title: `Item ${i}` } })))
    expect(searchAll([{ id: 'm', name: 'Many.kdbx', db: many }], 'item', defaultSearchOptions, iconUrl).results.length).toBe(MAX_RESULTS)
  })

  it('offers only what the entry has', () => {
    const { results } = searchAll([work()], 'git', defaultSearchOptions, iconUrl)
    expect(results[0].actions).toEqual(['autotype', 'user', 'password', 'url', 'open', 'edit', 'show'])
    // Not a web address: copied, not opened.
    expect(results[1].actions).toEqual(['autotype', 'user', 'password', 'url', 'edit', 'show'])
    expect(results[2].actions).toEqual(['autotype', 'edit', 'show'])
    expect(results[0].variants).toEqual(['{USERNAME}{TAB}{PASSWORD}', '{USERNAME}', '{PASSWORD}', '{URL}'])
  })

  it('leaves auto-type out when it is off for the entry', () => {
    const doc = work()
    const entry = [...doc.db.getDefaultGroup().allEntries()].find((e) => e.fields.get('Title') === 'GitHub')!
    entry.autoType.enabled = false
    expect(entryActions(entry, new FieldRefs(doc.db))).not.toContain('autotype')
  })
})

describe('panel chips', () => {
  it('merges pinned searches, predefined searches with entries, and tags', () => {
    const w = work()
    pinSearch(w.db, 'git', defaultSearchOptions)
    const { chips, tags } = panelChips([w.db, home().db], false)
    expect(chips.map((c) => [c.kind, c.query])).toEqual([
      ['pinned', 'git'],
      ['condition', 'is:weak']
    ])
    // Tags differing only by case are one chip, counted across databases.
    expect(tags.map((c) => [c.label, c.query, c.count])).toEqual([
      ['dev', 'tag:dev', 3],
      ['money', 'tag:money', 1],
      ['ops', 'tag:ops', 1]
    ])
  })

  it('leaves the predefined searches out when the sidebar hides them', () => {
    expect(panelChips([work().db], true).chips).toEqual([])
  })

  it('leaves out a predefined search hidden alone, but not the same search pinned (CR-089)', () => {
    const w = work()
    expect(panelChips([w.db], false, ['has:totp']).chips.map((c) => c.query)).toEqual(['is:weak'])
    expect(panelChips([w.db], false, ['is:weak']).chips).toEqual([])
    pinSearch(w.db, 'is:weak', defaultSearchOptions)
    expect(panelChips([w.db], false, ['is:weak']).chips.map((c) => [c.kind, c.query])).toEqual([['pinned', 'is:weak']])
  })
})

describe('panel keys', () => {
  const press = (key: string, mod = false, shift = false, alt = false): ReturnType<typeof keyCommand> => keyCommand({ key, mod, shift, alt })
  it('moves, auto-types, acts and closes', () => {
    expect(press('ArrowDown')).toEqual({ move: 1 })
    expect(press('ArrowUp')).toEqual({ move: -1 })
    expect(press('Enter')).toEqual({ action: 'autotype' })
    expect(press('Enter', true)).toEqual({ action: 'show' })
    expect(press('b', true)).toEqual({ action: 'user' })
    expect(press('C', true, true)).toEqual({ action: 'password' })
    expect(press('t', true)).toEqual({ action: 'totp' })
    expect(press('u', true)).toEqual({ action: 'url' })
    expect(press('o', true)).toEqual({ action: 'open' })
    expect(press('e', true)).toEqual({ action: 'edit' })
    expect(press('Escape')).toBe('close')
  })
  it('leaves typing and text editing to the search box', () => {
    for (const k of ['a', 'ArrowLeft', 'Backspace', ' ']) expect(press(k)).toBeNull()
    for (const k of ['a', 'c', 'v', 'x', 'z']) expect(press(k, true)).toBeNull()
    expect(press('c', true)).toBeNull()
    expect(press('Enter', false, true)).toBeNull()
    expect(press('b', true, false, true)).toBeNull()
  })
  it('writes shortcuts as each system does', () => {
    expect(shortcutLabel('CmdOrCtrl+Shift+C', true)).toBe('⇧⌘C')
    expect(shortcutLabel('CmdOrCtrl+Shift+C', false)).toBe('Ctrl+Shift+C')
    expect(shortcutLabel('Alt+Command+K', true)).toBe('⌥⌘K')
    expect(shortcutLabel('Control+Alt+K', false)).toBe('Ctrl+Alt+K')
    expect(shortcutLabel('Enter', true)).toBe('↩')
  })
})

describe('panel shortcut', () => {
  it('has a default for each system', () => {
    expect(defaultPanelShortcut('darwin')).toBe('Command+Alt+K')
    expect(defaultPanelShortcut('win32')).toBe('Control+Alt+K')
    expect(defaultPanelShortcut('linux')).toBe('Control+Alt+K')
  })
  it('keeps well-formed shortcuts, in a fixed order', () => {
    expect(sanitizeShortcut('Shift+Control+F5')).toBe('Control+Shift+F5')
    expect(sanitizeShortcut('Alt+Command+K')).toBe('Command+Alt+K')
    expect(sanitizeShortcut('')).toBe('')
    for (const bad of ['K', 'Shift+K', 'Control+Control+K', 'Hyper+K', 'Control+', 'Control+KK', 5, null, 'Control+K'.repeat(10)]) expect(sanitizeShortcut(bad)).toBeNull()
  })
  it('reads the key from its place, whatever ⌥ makes of it', () => {
    const key = { key: 'π', code: 'KeyP', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false }
    expect(acceleratorOf(key, true)).toBe('Command+Alt+P')
    expect(acceleratorOf({ ...key, metaKey: false, ctrlKey: true }, false)).toBe('Control+Alt+P')
    expect(acceleratorOf({ ...key, code: 'AltLeft' }, true)).toBeNull()
    expect(acceleratorOf({ ...key, metaKey: false, altKey: false, shiftKey: true }, true)).toBeNull()
  })
  it('knows shortcuts the systems keep', () => {
    expect(isReservedShortcut('Command+Space')).toBe(true)
    expect(isReservedShortcut('Alt+Space')).toBe(true)
    expect(isReservedShortcut('Command+Alt+K')).toBe(false)
  })
})

describe('panel requests', () => {
  it('keeps what the main window does for the panel', () => {
    expect(sanitizePanelRequest({ type: 'action', doc: 'd1', id: 'e', action: 'edit' })).toEqual({ type: 'action', doc: 'd1', id: 'e', action: 'edit' })
    expect(sanitizePanelRequest({ type: 'action', doc: 'd1', id: 'e', action: 'show' })).toEqual({ type: 'action', doc: 'd1', id: 'e', action: 'show' })
    expect(sanitizePanelRequest({ type: 'unlock', doc: 'd1', password: '' })).toEqual({ type: 'unlock', doc: 'd1', password: '' })
  })
  it('refuses the rest: searches, copies and codes are asked of the vault by the main process (CR-057 part 4)', () => {
    expect(sanitizePanelRequest({ type: 'steps', doc: 'd1', id: 'e', sequence: null })).toBeNull()
    expect(sanitizePanelRequest({ type: 'search', query: 'git' })).toBeNull()
    expect(sanitizePanelRequest({ type: 'state' })).toBeNull()
    expect(sanitizePanelRequest({ type: 'totp', doc: 'd1', id: 'e1' })).toBeNull()
    expect(sanitizePanelRequest({ type: 'action', doc: 'd1', id: 'e', action: 'password' })).toBeNull()
    expect(sanitizePanelRequest({ type: 'action', doc: 'd1', id: 'e', action: 'autotype' })).toBeNull()
    expect(sanitizePanelRequest({ type: 'action', doc: 'd1', id: 'e', action: 'delete' })).toBeNull()
    expect(sanitizePanelRequest(null)).toBeNull()
  })
  it('types only known variants', () => {
    expect(sanitizeTypeRequest({ doc: 'd1', id: 'e' })).toEqual({ doc: 'd1', id: 'e', sequence: null })
    expect(sanitizeTypeRequest({ doc: 'd1', id: 'e', sequence: '{PASSWORD}' })).toEqual({ doc: 'd1', id: 'e', sequence: '{PASSWORD}' })
    expect(sanitizeTypeRequest({ doc: 'd1', id: 'e', sequence: '{PASSWORD}{ENTER}' })).toBeNull()
    expect(sanitizeTypeRequest({ doc: '', id: 'e' })).toBeNull()
  })
})

describe('one-time code in the panel (CR-024)', () => {
  // RFC 6238's SHA-1 secret, "12345678901234567890".
  const S = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  let refs: FieldRefs
  const entryWith = (fields: Record<string, string>): ReturnType<typeof addEntry> => {
    const db = database('Codes', [{ fields: { Title: 'Site', ...fields } }])
    refs = new FieldRefs(db)
    return db.getDefaultGroup().entries[0]
  }

  it('gives the code and when it ends, never the secret', async () => {
    const e = entryWith({ otp: `otpauth://totp/x?secret=${S}&digits=8` })
    const totp = await entryTotpCode(e, refs, 59_000)
    expect(totp).toEqual({ code: '94287082', ends: 60_000, period: 30, steam: false })
    expect(JSON.stringify(totp)).not.toContain(S)
  })

  it('ends with the period, whatever its length', async () => {
    const e = entryWith({ otp: `otpauth://totp/x?secret=${S}&period=60` })
    expect((await entryTotpCode(e, refs, 61_500))?.ends).toBe(120_000)
  })

  it('gives Steam codes, marked as such', async () => {
    const e = entryWith({ otp: `otpauth://totp/x?secret=${S}&encoder=steam` })
    expect(await entryTotpCode(e, refs, 1111111109000)).toEqual({ code: 'PY4YB', ends: 1111111110000, period: 30, steam: true })
  })

  it('gives nothing for an entry without one', async () => {
    expect(await entryTotpCode(entryWith({}), refs)).toBeNull()
  })

  it('passes on only the code, its end and its kind', () => {
    const now = 1_000_000
    expect(sanitizeTotp({ code: '123456', ends: now + 20_000, period: 30, steam: false, secret: S }, now)).toEqual({ code: '123456', ends: now + 20_000, period: 30, steam: false })
    expect(sanitizeTotp({ code: 'PY4YB', ends: now + 1, period: 30, steam: true }, now)).toEqual({ code: 'PY4YB', ends: now + 1, period: 30, steam: true })
    const ok = { code: '123456', ends: now + 1, period: 30 }
    for (const bad of [null, 'x', { ...ok, code: S }, { ...ok, code: '12 34' }, { ...ok, ends: now }, { ...ok, ends: now + 90_000_000 }, { code: '123456' }, { ...ok, period: 0 }, { ...ok, period: 1.5 }, { ...ok, period: 86_401 }, { code: '123456', ends: now + 1 }])
      expect(sanitizeTotp(bad, now), JSON.stringify(bad)).toBeNull()
  })

  it('is shown by default', () => {
    expect(defaultSettings.panelTotp).toBe(true)
  })

  it('starts from an empty search by default', () => {
    expect(defaultSettings.panelKeepSearch).toBe(false)
  })
})
