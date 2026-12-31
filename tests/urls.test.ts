import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import { addEntry, applyEntryDraft, createDatabase, entryDraft, fieldText, isProtected, type EntryDraft } from '../src/renderer/src/kdbx/database'
import { entryUrls, findLogins } from '../src/renderer/src/kdbx/browser'
import { defaultSearchOptions as defaults, searchEntries } from '../src/renderer/src/kdbx/search'
import { addUrl, completeUrl, hostProblem, isUrlField, nextUrlKey, urlProblem } from '../src/renderer/src/kdbx/urls'

const make = (): { db: kdbxweb.Kdbx; e: kdbxweb.KdbxEntry } => {
  const db = createDatabase('Test', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
  return { db, e: addEntry(db, db.getDefaultGroup()) }
}
const add = (d: EntryDraft, value: string): void => {
  d.custom = addUrl(d.custom)
  d.custom[d.custom.length - 1].value = value
}

describe('additional URLs', () => {
  it('knows their fields and takes the first free name', () => {
    expect(['KP2A_URL', 'KP2A_URL_12', 'KP2A_URL_', 'KP2A_URLS', 'URL'].map(isUrlField)).toEqual([true, true, false, false, false])
    expect(nextUrlKey([])).toBe('KP2A_URL')
    expect(nextUrlKey(['KP2A_URL', 'KP2A_URL_2'])).toBe('KP2A_URL_1')
  })

  it('stores what was added, without the empty ones, and the browser finds it', async () => {
    const { db, e } = make()
    const d = entryDraft(e)
    d.url = 'example.com'
    for (const url of ['https://one.test', ' ', 'two.test']) add(d, url)
    await applyEntryDraft(db, e, d)
    expect([...e.fields.keys()].filter(isUrlField)).toEqual(['KP2A_URL', 'KP2A_URL_2'])
    expect(entryUrls(e)).toEqual(['example.com', 'https://one.test', 'two.test'])
    for (const site of ['https://example.com/', 'https://one.test/in', 'https://www.two.test/']) {
      expect((await findLogins(db, site, '')).toConfirm).toEqual([e])
    }
  })

  it('keeps names and protection, also when one is removed', async () => {
    const { db, e } = make()
    e.fields.set('KP2A_URL', 'a.test')
    e.fields.set('KP2A_URL_5', kdbxweb.ProtectedValue.fromString('b.test'))
    const d = entryDraft(e)
    d.custom = d.custom.filter((f) => f.value !== 'a.test').map((f) => ({ ...f, value: 'c.test' }))
    await applyEntryDraft(db, e, d)
    expect(e.fields.has('KP2A_URL')).toBe(false)
    expect(fieldText(e, 'KP2A_URL_5')).toBe('c.test')
    expect(isProtected(e, 'KP2A_URL_5')).toBe(true)
  })

  it('loses nothing when a field typed in Custom takes the name of one', async () => {
    const { db, e } = make()
    const d = entryDraft(e)
    add(d, 'a.test')
    d.custom.push({ key: ' KP2A_URL ', value: 'typed.test', protected: false })
    await applyEntryDraft(db, e, d)
    expect(entryUrls(e).sort()).toEqual(['a.test', 'typed.test'])
    expect(entryDraft(e).custom.every((f) => f.url)).toBe(true)
  })

  it('says when a URL cannot match', () => {
    expect(['', 'example.com', 'https://a.test:8443/x', 'exa mple', 'https://', '*.example.com', 'https://*.example.com', 'a.test/*'].map(urlProblem)).toEqual([
      null, null, null, 'invalid', 'invalid', 'wildcard', 'wildcard', null
    ])
    // As Chromium parses them.
    expect(['exa%20mple', '%2A.example.com', 'example.com', 'xn--9ca.test'].map(hostProblem)).toEqual(['invalid', 'wildcard', null, null])
  })

  it('are searched like the URL', () => {
    const { db, e } = make()
    e.fields.set('URL', 'https://main.test')
    e.fields.set('KP2A_URL', 'https://other.test')
    e.fields.set('KP2A_URL_1', kdbxweb.ProtectedValue.fromString('https://third.test'))
    for (const q of ['url:main', 'url:other', 'website:third', 'other.test', 'url:main url:third']) expect(searchEntries(db, q)).toEqual([e])
    expect(searchEntries(db, 'url:absent')).toEqual([])
    const noUrl = { ...defaults, fields: { ...defaults.fields, url: false } }
    expect(searchEntries(db, 'other.test', noUrl)).toEqual([])
    expect(searchEntries(db, 'url:other', noUrl)).toEqual([e])
    expect(searchEntries(db, 'url:^https://third', { ...defaults, regex: true })).toEqual([e])
  })
})

describe('https:// put by itself', () => {
  it('comes with the first character, and leaves a text with its own scheme alone', () => {
    const fresh = (t: string) => completeUrl(t, true)
    expect(['e', 'h', 'example.com', 'localhost:8080', '192.168.1.1', '*.example.com', '[::1]', 'éa.fr'].map(fresh)).toEqual(
      ['e', 'h', 'example.com', 'localhost:8080', '192.168.1.1', '*.example.com', '[::1]', 'éa.fr'].map((t) => `https://${t}`)
    )
    for (const t of ['', ' ', 'https://a.com', 'http://a.com', 'mailto:a@b.c', 'cmd://x', '{REF:A@T:Main}', '"https://a.com/x"', '/path']) expect(fresh(t)).toBe(t)
    // Typed one by one, in all.
    for (const t of ['https://a.com', 'http://a.com', 'ssh://host', 'a.com/x://y']) {
      const typed = [...t].reduce((v, c) => completeUrl(v + c, !v), '')
      expect(typed).toBe(t.startsWith('a') ? `https://${t}` : t)
    }
    // Cut down by the user: not put back.
    expect(completeUrl('a.com', false)).toBe('a.com')
  })

  it('is not stored alone', async () => {
    const { db, e } = make()
    const d = entryDraft(e)
    d.url = 'https://'
    add(d, 'https://')
    await applyEntryDraft(db, e, d)
    expect(fieldText(e, 'URL')).toBe('')
    expect(entryDraft(e).custom).toEqual([])
  })
})
