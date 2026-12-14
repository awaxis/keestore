import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { autoTypeSteps } from '../src/renderer/src/kdbx/autotype'
import { windowResults } from '../src/renderer/src/kdbx/panel'
import { directRegexTest, entriesForWindow, MAX_PATTERN, patternError, regexOf, sequenceForWindow, titleMatches, wildcardMatch, type RegexTest } from '../src/renderer/src/kdbx/windowMatch'
import { searchReply, type PanelSearchReply } from '../src/shared/panel'
import { defaultSettings } from '../src/shared/api'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function vault(): { db: K.Kdbx; group: K.Group } {
  const db = K.createDatabase('Vault', 'pw', null, kdf)
  return { db, group: db.createGroup(db.getDefaultGroup(), 'Web') }
}

function entry(db: K.Kdbx, group: K.Group, title: string, windows: K.WindowAssociation[] = [], url = ''): K.Entry {
  const e = db.createEntry(group)
  e.fields.set('Title', title)
  e.fields.set('UserName', 'ann')
  e.fields.set('URL', url)
  e.autoType.items = windows.map((w) => ({ window: w.window, keystrokeSequence: w.sequence }))
  return e
}

const docs = (db: K.Kdbx, id = 'doc1'): { id: string; db: K.Kdbx; name: string }[] => [{ id, db, name: 'Vault.kdbx' }]
const titles = (found: { entry: K.Entry }[]): string[] => found.map((f) => K.fieldText(f.entry, 'Title'))

describe('window title patterns (CR-030)', () => {
  it('match the whole title, case ignored, * standing for any text', () => {
    expect(wildcardMatch('GitHub - Sign in', 'github - sign in')).toBe(true)
    expect(wildcardMatch('GitHub', 'GitHub - Sign in')).toBe(false)
    expect(wildcardMatch('*GitHub*', 'Sign in to GitHub · GitHub — Mozilla Firefox')).toBe(true)
    expect(wildcardMatch('Sign in*Firefox', 'Sign in to GitHub — Mozilla Firefox')).toBe(true)
    expect(wildcardMatch('Sign in*Chrome', 'Sign in to GitHub — Mozilla Firefox')).toBe(false)
    expect(wildcardMatch('*', 'anything')).toBe(true)
    expect(wildcardMatch('', 'anything')).toBe(false)
    expect(wildcardMatch('a.c', 'abc')).toBe(false)
  })

  it('never take long, whatever the stars', () => {
    const started = Date.now()
    expect(wildcardMatch(`${'*a'.repeat(200)}*b`, 'a'.repeat(1024))).toBe(false)
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('between // and // are regular expressions, found anywhere in the title', async () => {
    expect(regexOf('//^Bank.*Login$//')).toBe('^Bank.*Login$')
    expect(regexOf('//')).toBeNull()
    expect(regexOf('/x/')).toBeNull()
    expect(patternError('//(unclosed//')).not.toBeNull()
    expect(patternError(`//${'a'.repeat(MAX_PATTERN + 1)}//`)).not.toBeNull()
    expect(patternError('//bank|banque//')).toBeNull()
    expect(patternError('Plain (text')).toBeNull()
    const { db, group } = vault()
    const e = entry(db, group, 'Bank', [{ window: '//banque|bank//', sequence: '' }])
    expect(titles(await entriesForWindow(docs(db), 'My BANK - Login', false, directRegexTest))).toEqual(['Bank'])
    expect(titles(await entriesForWindow(docs(db), 'Mail', false, directRegexTest))).toEqual([])
    void e
  })

  it('skip a regular expression that takes too long', async () => {
    const { db, group } = vault()
    entry(db, group, 'Slow', [{ window: '//(a+)+$//', sequence: '' }])
    entry(db, group, 'Fast', [{ window: '*Bank*', sequence: '' }])
    const timedOut: RegexTest = async () => null
    expect(titles(await entriesForWindow(docs(db), 'Bank aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab', false, timedOut))).toEqual(['Fast'])
  })
})

describe('window associations in the file (CR-030)', () => {
  it('are saved and read back as the standard AutoType/Association elements', async () => {
    const { db, group } = vault()
    const e = entry(db, group, 'Bank')
    await K.applyEntryDraft(db, e, {
      ...K.entryDraft(e),
      windows: [
        { window: '  *Bank*  ', sequence: '{PASSWORD}{ENTER}' },
        { window: '//banque//', sequence: '' },
        { window: '   ', sequence: '{USERNAME}' }
      ]
    })
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    const read = K.findEntry(back, e.uuid.id)!
    expect(K.associations(read)).toEqual([
      { window: '*Bank*', sequence: '{PASSWORD}{ENTER}' },
      // Without a sequence, as KeePass writes it: kept, the entry's sequence is typed.
      { window: '//banque//', sequence: '' }
    ])
  })

  it('are kept in the history, and the history says auto-type changed', async () => {
    const { db, group } = vault()
    const e = entry(db, group, 'Bank', [{ window: '*Old*', sequence: '' }])
    await K.applyEntryDraft(db, e, { ...K.entryDraft(e), windows: [{ window: '*New*', sequence: '' }] })
    expect(K.associations(e)).toEqual([{ window: '*New*', sequence: '' }])
    expect(K.associations(e.history.at(-1)!)).toEqual([{ window: '*Old*', sequence: '' }])
    // The version in the history is a copy: changing the entry leaves it as it was.
    e.autoType.items.push({ window: '*More*', keystrokeSequence: '' })
    expect(e.history.at(-1)!.autoType.items).toHaveLength(1)
  })

  it('are merged with the rest of the entry', async () => {
    const { db, group } = vault()
    const e = entry(db, group, 'Bank')
    // Changed a while ago: the change in the other copy is newer.
    e.times.lastModTime = e.times.locationChanged = new Date('2026-01-01T10:00:00Z')
    const file = await K.saveDatabase(db)
    const here = await K.openDatabase(file, 'pw')
    const there = await K.openDatabase(file, 'pw')
    const theirs = K.findEntry(there, e.uuid.id)!
    await K.applyEntryDraft(there, theirs, { ...K.entryDraft(theirs), windows: [{ window: '*Bank*', sequence: '{PASSWORD}' }] })
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(K.associations(K.findEntry(here, e.uuid.id)!)).toEqual([{ window: '*Bank*', sequence: '{PASSWORD}' }])
  })
})

describe('entries for the window in front (CR-030)', () => {
  it('leave out entries without auto-type, in the recycle bin, or expired', async () => {
    const { db, group } = vault()
    const all = [{ window: '*Bank*', sequence: '' }]
    entry(db, group, 'Typed', all)
    entry(db, group, 'Off', all).autoType.enabled = false
    const old = entry(db, group, 'Expired', all)
    old.times.expires = true
    old.times.expiryTime = new Date(2000, 0, 1)
    const binned = entry(db, group, 'Deleted', all)
    db.remove(binned)
    const quiet = db.createGroup(db.getDefaultGroup(), 'Quiet')
    quiet.enableAutoType = false
    entry(db, quiet, 'In a group without auto-type', all)
    expect(titles(await entriesForWindow(docs(db), 'My Bank', false, directRegexTest))).toEqual(['Typed'])
  })

  it('by title or host only when the setting is on, after the associated ones', async () => {
    expect(defaultSettings.matchWindowTitles).toBe(false)
    const { db, group } = vault()
    entry(db, group, 'GitHub', [], 'https://github.com/login')
    entry(db, group, 'Mail', [], 'https://www.example.org')
    entry(db, group, 'Associated', [{ window: '*Firefox*', sequence: '' }])
    entry(db, group, 'ab', [])
    const window = 'Sign in to GitHub — example.org — Firefox'
    expect(titles(await entriesForWindow(docs(db), window, false, directRegexTest))).toEqual(['Associated'])
    expect(titles(await entriesForWindow(docs(db), window, true, directRegexTest))).toEqual(['Associated', 'GitHub', 'Mail'])
  })

  it('looks through every unlocked database', async () => {
    const a = vault()
    const b = vault()
    entry(a.db, a.group, 'First', [{ window: 'Bank', sequence: '' }])
    entry(b.db, b.group, 'Second', [{ window: 'bank', sequence: '' }])
    const found = await entriesForWindow([...docs(a.db, 'a'), ...docs(b.db, 'b')], 'BANK', false, directRegexTest)
    expect(found.map((f) => f.doc.id)).toEqual(['a', 'b'])
  })

  it("types the first matching association's sequence, else the entry's", async () => {
    const { db, group } = vault()
    const e = entry(db, group, 'Bank', [
      { window: '*Login*', sequence: '{PASSWORD}{ENTER}' },
      { window: '*Bank*', sequence: '{USERNAME}' },
      { window: '*Other*', sequence: '' }
    ])
    e.fields.set('Password', 'secret')
    expect(await sequenceForWindow(e, 'Bank Login', directRegexTest)).toBe('{PASSWORD}{ENTER}')
    expect(await sequenceForWindow(e, 'Bank', directRegexTest)).toBe('{USERNAME}')
    expect(await sequenceForWindow(e, 'Other', directRegexTest)).toBeNull()
    expect(await sequenceForWindow(e, 'Mail', directRegexTest)).toBeNull()
    expect(await autoTypeSteps(e, (await sequenceForWindow(e, 'Bank Login', directRegexTest)) ?? undefined)).toEqual([{ text: 'secret' }, { key: 'enter' }])
  })

  it('titleMatches needs a title of three characters or a host with a dot', () => {
    const { db, group } = vault()
    expect(titleMatches(entry(db, group, 'ab'), 'tab bar')).toBe(false)
    expect(titleMatches(entry(db, group, 'x', [], 'http://localhost'), 'localhost')).toBe(false)
    expect(titleMatches(entry(db, group, 'x', [], 'ftp://files.example.org'), 'files.example.org')).toBe(false)
  })
})

describe('the window title stays out of the panel (CR-030)', () => {
  it('is not in the results', async () => {
    const { db, group } = vault()
    entry(db, group, 'Bank', [{ window: '*Private Window Title*', sequence: '' }])
    const title = 'My Private Window Title 12345'
    const reply = await windowResults(docs(db), title, true, () => '', directRegexTest)
    expect(reply.forWindow).toBe(true)
    expect(reply.results.map((r) => r.title)).toEqual(['Bank'])
    expect(JSON.stringify(reply)).not.toContain('12345')
  })

  it('the panel gets only the results, the error and the flag of what the vault answered', () => {
    const answered = { results: [], error: null, forWindow: true, window: 'Secret title' } as unknown as PanelSearchReply
    expect(searchReply(answered)).toEqual({ results: [], error: null, forWindow: true })
    expect(searchReply(null)).toEqual({ results: [], error: null, forWindow: false })
    expect(searchReply({ ok: true } as unknown as PanelSearchReply)).toEqual({ results: [], error: null, forWindow: false })
  })
})
