import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addEntry, applyEntryDraft, createDatabase, entryDraft, removeItem } from '../src/renderer/src/kdbx/database'
import {
  addRecent,
  allTags,
  defaultSearchOptions as defaults,
  isPinned,
  parseQuery,
  pinnedSearches,
  pinSearch,
  queryError,
  searchEntries,
  tagQuery,
  unpinSearch
} from '../src/renderer/src/kdbx/search'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function sample(): { db: kdbxweb.Kdbx; github: kdbxweb.KdbxEntry; gitlab: kdbxweb.KdbxEntry; bank: kdbxweb.KdbxEntry } {
  const db = createDatabase('Test', 'pw', null, fastKdf)
  const root = db.getDefaultGroup()
  const make = (fields: Record<string, string | kdbxweb.ProtectedValue>, tags: string[] = [], group = root): kdbxweb.KdbxEntry => {
    const e = addEntry(db, group)
    for (const [k, v] of Object.entries(fields)) e.fields.set(k, v)
    e.tags = tags
    return e
  }
  const github = make({ Title: 'GitHub', UserName: 'alice', URL: 'https://github.com', 'API key': 'ghp-123' }, ['work', 'dev'])
  const gitlab = make({ Title: 'GitLab', UserName: 'bob', Notes: 'homework account' }, ['homework'])
  const banking = db.createGroup(root, 'Banking')
  const bank = make({ Title: 'My Bank', UserName: 'alice', Password: kdbxweb.ProtectedValue.fromString('s3cret'), Secret: kdbxweb.ProtectedValue.fromString('pin 4242') }, [], banking)
  return { db, github, gitlab, bank }
}

describe('query parsing', () => {
  const names = new Map([['api key', 'API key']])
  it('splits words, phrases and field prefixes', () => {
    expect(parseQuery('git  "my bank" title:hub user:"a b" "API key":abc', names, false)).toEqual([
      { field: null, value: 'git' },
      { field: null, value: 'my bank' },
      { field: 'Title', value: 'hub' },
      { field: 'UserName', value: 'a b' },
      { field: 'API key', value: 'abc' }
    ])
  })
  it('treats unknown prefixes and URLs as plain text', () => {
    expect(parseQuery('https://github.com foo:bar', names, false)).toEqual([
      { field: null, value: 'https://github.com' },
      { field: null, value: 'foo:bar' }
    ])
  })
  it('only knows pass: when protected fields are searched', () => {
    expect(parseQuery('pass:x', names, false)).toEqual([{ field: null, value: 'pass:x' }])
    expect(parseQuery('pass:x', names, true)).toEqual([{ field: 'Password', value: 'x' }])
  })
  it('quotes tags with spaces', () => {
    expect(tagQuery('work')).toBe('tag:work')
    expect(tagQuery('my tag')).toBe('tag:"my tag"')
  })
})

describe('searching', () => {
  it('needs every word, in any checked field, and skips the recycle bin', () => {
    const { db, github } = sample()
    expect(searchEntries(db, 'git alice')).toEqual([github])
    removeItem(db, github)
    expect(searchEntries(db, 'github')).toEqual([])
  })
  it('follows the field checkboxes, but prefixes always work', () => {
    const { db, github } = sample()
    const noTitle = { ...defaults, fields: { ...defaults.fields, title: false } }
    expect(searchEntries(db, 'GitHub', noTitle)).toEqual([github]) // still found by its URL
    const titleOnly = { ...defaults, fields: { title: false, username: false, url: false, notes: false, custom: false, tags: false } }
    expect(searchEntries(db, 'github', titleOnly)).toEqual([])
    expect(searchEntries(db, 'title:github', titleOnly)).toEqual([github])
    expect(searchEntries(db, 'ghp-123')).toEqual([github]) // custom fields
    expect(searchEntries(db, '"api key":ghp', titleOnly)).toEqual([github])
  })
  it('matches a tag prefix exactly, and tags partially as plain words', () => {
    const { db, github, gitlab } = sample()
    expect(searchEntries(db, 'tag:work')).toEqual([github])
    expect(searchEntries(db, 'tag:WORK')).toEqual([github])
    expect(searchEntries(db, 'homework')).toEqual([gitlab])
    expect(searchEntries(db, 'tag:work user:alice')).toEqual([github])
    expect(searchEntries(db, 'tag:work user:bob')).toEqual([])
  })
  it('searches passwords and protected fields only when asked', () => {
    const { db, bank } = sample()
    expect(searchEntries(db, 's3cret')).toEqual([])
    expect(searchEntries(db, '4242')).toEqual([])
    const withProtected = { ...defaults, protectedFields: true }
    expect(searchEntries(db, 's3cret', withProtected)).toEqual([bank])
    expect(searchEntries(db, '4242', withProtected)).toEqual([bank])
    expect(searchEntries(db, 'pass:s3c', withProtected)).toEqual([bank])
  })
  it('supports case sensitivity and regular expressions', () => {
    const { db, github, gitlab } = sample()
    expect(searchEntries(db, 'github', { ...defaults, caseSensitive: true })).toEqual([github]) // the URL is lowercase
    expect(searchEntries(db, 'GITHUB', { ...defaults, caseSensitive: true })).toEqual([])
    expect(searchEntries(db, '^Git(Hub|Lab)$', { ...defaults, regex: true }).sort((a, b) => a.uuid.id.localeCompare(b.uuid.id))).toEqual(
      [github, gitlab].sort((a, b) => a.uuid.id.localeCompare(b.uuid.id))
    )
    expect(queryError('a(', { ...defaults, regex: true })).toBeTruthy()
    expect(searchEntries(db, 'a(', { ...defaults, regex: true })).toEqual([])
  })
  it('searches old versions and the selected group when asked', async () => {
    const { db, github, bank } = sample()
    await applyEntryDraft(db, github, { ...entryDraft(github), title: 'Renamed' })
    expect(searchEntries(db, 'title:github')).toEqual([])
    expect(searchEntries(db, 'title:github', { ...defaults, history: true })).toEqual([github])
    expect(searchEntries(db, 'alice', { ...defaults, groupOnly: true }, bank.parentGroup!)).toEqual([bank])
  })
  it('lists tags with counts', () => {
    const { db } = sample()
    expect(allTags(db)).toEqual([
      { tag: 'dev', count: 1 },
      { tag: 'homework', count: 1 },
      { tag: 'work', count: 1 }
    ])
  })
})

describe('pinned and recent searches', () => {
  it('pins searches with their options in the database', async () => {
    const { db } = sample()
    pinSearch(db, 'tag:work', { ...defaults, regex: true })
    pinSearch(db, 'tag:work', defaults) // no duplicates
    expect(isPinned(db, 'tag:work')).toBe(true)
    expect(pinnedSearches(db)).toEqual([{ query: 'tag:work', options: { ...defaults, regex: true } }])
    unpinSearch(db, 'tag:work')
    expect(pinnedSearches(db)).toEqual([])
  })
  it('keeps recent searches unique, newest first', () => {
    expect(addRecent(['b', 'a'], 'a')).toEqual(['a', 'b'])
    expect(addRecent(['a'], '  ')).toEqual(['a'])
    expect(addRecent(Array.from({ length: 20 }, (_, i) => String(i)), 'new')).toHaveLength(20)
  })
})
