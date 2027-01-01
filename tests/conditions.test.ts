import { beforeEach, describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import * as K from '../src/renderer/src/kdbx/database'
import { conditionCounts, defaultSearchOptions as d, expiredCount, parseQuery, queryError, searchEntries, type SearchOptions } from '../src/renderer/src/kdbx/search'
import { newSettings, readSettings, SETTINGS_NAME, writeSettings } from '../src/renderer/src/kdbx/ssh'
import { addShare } from '../src/renderer/src/kdbx/share'

let db: K.Kdbx
let root: K.Group
const STRONG = 'kV9#mQ2!xL7@pR4$wT'
const add = (title: string, group = root, password = STRONG): K.Entry => {
  const e = K.addEntry(db, group)
  e.fields.set('Title', title)
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString(password))
  return e
}
const expire = (e: K.Entry | K.Group, ms = -1000): void => {
  e.times.expires = true
  e.times.expiryTime = new Date(Date.now() + ms)
}
const find = (q: string, o: Partial<SearchOptions> = {}, group?: K.Group): string[] =>
  searchEntries(db, q, { ...d, ...o }, group).map((e) => K.fieldText(e, 'Title')).sort()

beforeEach(() => {
  db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
  root = db.getDefaultGroup()
})

describe('is:expired', () => {
  it('follows the entry, not its group', () => {
    expire(add('past'))
    expire(add('future'), 60_000)
    const off = add('off')
    expire(off)
    off.times.expires = false
    const g = K.addGroup(db, root)
    expire(g)
    add('in expired group', g)
    expect(find('is:expired')).toEqual(['past'])
    expect(find('IS:Expired')).toEqual(['past'])
    expect(expiredCount(db)).toBe(1)
  })

  it('counts the current version only, also with the history', () => {
    const e = add('x')
    expire(e)
    e.pushHistory()
    e.times.expires = false
    expect(find('is:expired', { history: true })).toEqual([])
  })
})

describe('is:expiring (CR-096)', () => {
  const DAY = 86_400_000
  it('is within 30 days, and not expired yet', () => {
    expire(add('past'))
    expire(add('tomorrow'), DAY)
    expire(add('in 29 days'), 29 * DAY)
    expire(add('in 31 days'), 31 * DAY)
    add('never')
    expect(find('is:expiring')).toEqual(['in 29 days', 'tomorrow'])
    expect(conditionCounts(db, ['is:expiring'])).toEqual({ 'is:expiring': 2 })
  })
})

describe('is:weak', () => {
  it('is under the limit, with a password that is one', () => {
    add('weak', root, 'abc123')
    add('strong')
    add('none', root, '')
    add('reference', root, '{REF:P@I:00}')
    add('just under', root, 'aaaaaaaaaa')
    add('just over', root, 'aaaaaaaaaaa')
    expect(K.passwordEntropy('aaaaaaaaaa')).toBeLessThan(50)
    expect(K.passwordEntropy('aaaaaaaaaaa')).toBeGreaterThanOrEqual(50)
    expect(find('is:weak')).toEqual(['just under', 'weak'])
  })
})

describe('has:totp', () => {
  it.each([
    ['otp', 'otpauth://totp/a?secret=JBSWY3DPEHPK3PXP'],
    ['otp', 'JBSWY3DPEHPK3PXP'],
    ['otp', 'key=JBSWY3DPEHPK3PXP&step=30&size=6'],
    ['TimeOtp-Secret-Base32', 'JBSWY3DPEHPK3PXP'],
    ['TimeOtp-Secret', 'secret'],
    ['TOTP Seed', 'JBSWY3DPEHPK3PXP']
  ])('reads %s %s', (key, value) => {
    add('with').fields.set(key, kdbxweb.ProtectedValue.fromString(value))
    add('without')
    expect(find('has:totp')).toEqual(['with'])
  })

  it('leaves out what cannot be read', () => {
    add('x').fields.set('otp', '!!')
    expect(find('has:totp')).toEqual([])
  })
})

describe('has:ssh', () => {
  it('needs settings that allow the key', () => {
    const put = (title: string, use: boolean): void => {
      const list = writeSettings([], { ...newSettings('k'), use })
      const file = list.find((a) => a.name === SETTINGS_NAME)!
      expect(readSettings([file])?.use).toBe(use)
      add(title).binaries.set(SETTINGS_NAME, file.data)
    }
    put('on', true)
    put('off', false)
    add('broken').binaries.set(SETTINGS_NAME, new TextEncoder().encode('x').buffer as ArrayBuffer)
    add('key alone').binaries.set('id_rsa', new ArrayBuffer(4))
    expect(find('has:ssh')).toEqual(['on'])
  })
})

describe('has:share', () => {
  it('finds the entries of live shares, alone or in a shared group', () => {
    const one = add('one')
    add('not shared')
    const g = K.addGroup(db, root)
    add('in group', g)
    add('in subgroup', K.addGroup(db, g))
    const gone = add('expired share')
    const share = (id: string, kind: 'entry' | 'group', items: string[], expires = '2099-01-01T00:00:00.000Z'): void =>
      addShare(db, { id, service: 'https://share.keestore.app', token: 't', created: '2026-12-22T10:00:00.000Z', expires, views: 5, kind, items, title: 'x' }, new Date('2026-12-22T10:00:00.000Z'))
    expect(find('has:share')).toEqual([])
    share('s1', 'entry', [one.uuid.id])
    share('s2', 'group', [g.uuid.id])
    share('s3', 'entry', [gone.uuid.id], '2026-12-22T11:00:00.000Z')
    expect(find('has:share')).toEqual(['in group', 'in subgroup', 'one'])
    expect(find('has:share one')).toEqual(['one'])
    expect(conditionCounts(db)['has:share']).toBe(3)
    expect(find('has:expired-share')).toEqual(['expired share'])
    // Shared again: no longer one to look at.
    share('s4', 'entry', [gone.uuid.id])
    expect(find('has:expired-share')).toEqual([])
  })
})

describe('combined', () => {
  it('narrows words, fields, and other conditions', () => {
    const a = add('alpha', root, 'abc')
    a.tags = ['work']
    expire(a)
    add('beta', root, 'abc')
    expire(add('gamma'))
    expect(find('is:weak tag:work')).toEqual(['alpha'])
    expect(find('is:weak is:expired')).toEqual(['alpha'])
    expect(find('beta is:weak')).toEqual(['beta'])
    expect(find('gamma is:weak')).toEqual([])
  })

  it('finds an old text of an entry that is so now', () => {
    const e = add('old name', root, 'abc')
    e.pushHistory()
    e.fields.set('Title', 'new name')
    expect(find('old is:weak', { history: true })).toEqual(['new name'])
    expect(find('old is:weak')).toEqual([])
  })

  it('ignores case, regular expressions and the checked fields', () => {
    add('weak', root, 'abc')
    expect(find('is:weak', { caseSensitive: true, regex: true, fields: { title: false, username: false, url: false, notes: false, custom: false, tags: false } })).toEqual(['weak'])
    expect(find('is:weak ^we.k$', { regex: true })).toEqual(['weak'])
    expect(queryError('is:weak', { ...d, regex: true })).toBeNull()
  })

  it('leaves quoted prefixes and other values as they were', () => {
    add('field').fields.set('is', 'weak')
    add('text').fields.set('Notes', 'is:happy')
    add('plain').fields.set('Notes', 'this is:weak-ish')
    expect(find('"is":weak')).toEqual(['field'])
    expect(parseQuery('is:happy', new Map(), false)).toEqual([{ field: null, value: 'is:happy' }])
    expect(parseQuery('"is:weak"', new Map(), false)).toEqual([{ field: null, value: 'is:weak' }])
    expect(find('"is:weak"')).toEqual(['plain'])
  })
})

describe('scope', () => {
  it('leaves out the bin and groups left out of searches, for counts as well', () => {
    const left = K.addGroup(db, root)
    left.enableSearching = false
    const sub = K.addGroup(db, root)
    expire(add('seen', sub, 'abc'))
    expire(add('left out', left, 'abc'))
    const gone = add('gone', root, 'abc')
    expire(gone)
    K.removeItem(db, gone)
    for (const q of ['is:expired', 'is:weak']) expect(find(q)).toEqual(['seen'])
    expect(conditionCounts(db)).toEqual({ 'is:expired': 1, 'is:weak': 1, 'has:totp': 0, 'has:ssh': 0, 'has:passkey': 0, 'has:share': 0 })
    expect(expiredCount(db)).toBe(1)
    expect(find('is:weak', { groupOnly: true }, left)).toEqual(['left out'])
  })

  it('stays fast on a large database', () => {
    for (let i = 0; i < 5000; i++) add(`e${i}`)
    const start = performance.now()
    conditionCounts(db)
    const ms = performance.now() - start
    console.log('5000 entries', Math.round(ms), 'ms')
    expect(ms).toBeLessThan(2000)
  })
})
