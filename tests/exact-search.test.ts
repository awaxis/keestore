import { beforeEach, describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import * as K from '../src/renderer/src/kdbx/database'
import { defaultSearchOptions as d, isPinned, parseQuery, pinSearch, queryError, searchEntries, type SearchOptions } from '../src/renderer/src/kdbx/search'

let db: K.Kdbx
const add = (title: string, fields: Record<string, string | kdbxweb.ProtectedValue> = {}): K.Entry => {
  const e = K.addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', title)
  e.fields.set('UserName', 'u')
  e.fields.set('URL', 'https://u.example')
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString('pw'))
  for (const [k, v] of Object.entries(fields)) e.fields.set(k, v)
  return e
}
const find = (q: string, o: Partial<SearchOptions> = {}): string[] => searchEntries(db, q, { ...d, ...o }).map((e) => K.fieldText(e, 'Title')).sort()
const secret = (s: string) => kdbxweb.ProtectedValue.fromString(s)

beforeEach(() => {
  db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
})

describe('exact match', () => {
  it('finds the whole field, and only it', () => {
    for (const x of ['Gmail', 'Gmail work', 'gmail', ' Gmail', 'My Bank', 'My Bank 2']) add(x)
    expect(find('title:=Gmail')).toEqual(['Gmail', 'gmail'])
    expect(find('title:=Gmail', { caseSensitive: true })).toEqual(['Gmail'])
    expect(find('TITLE:="my bank"')).toEqual(['My Bank'])
    expect(find('title:=" Gmail"')).toEqual([' Gmail'])
    expect(find('title:=Gma')).toEqual([])
    expect(find('title:Gma')).toHaveLength(4)
    expect(find('title:=É')).toEqual([])
  })

  it('works with each field, and combined', () => {
    add('a', { UserName: 'joe', Notes: 'one line', Key: 'abc', 'API key': 'x y' })
    add('b', { UserName: 'joe2', Notes: 'one line more', Key: 'abcd', 'API key': 'x y z' })
    for (const q of ['user:=joe', 'username:=joe', 'notes:="one line"', 'key:=ABC', '"API key":="x y"', 'user:=joe key:=abc', 'joe key:=abc']) expect(find(q)).toEqual(['a'])
    expect(find('user:=joe key:=abcd')).toEqual([])
  })

  it('compares the URL and the additional ones as texts', () => {
    add('main', { URL: 'https://a.example' })
    add('slash', { URL: 'https://a.example/' })
    add('more', { KP2A_URL: 'https://a.example' })
    add('part', { KP2A_URL: 'https://a.example/x' })
    expect(find('url:=https://a.example')).toEqual(['main', 'more'])
  })

  it('needs the option for passwords and protected fields', () => {
    add('a', { Password: secret('Secret'), Pin: secret('12') })
    add('b', { Password: secret('Secret2'), Pin: secret('123') })
    expect(find('pass:=secret')).toEqual([])
    expect(find('pin:=12')).toEqual([])
    expect(find('pass:=secret', { protectedFields: true })).toEqual(['a'])
    expect(find('pin:=12', { protectedFields: true })).toEqual(['a'])
  })

  it('finds previous versions with the history', () => {
    const e = add('old')
    e.pushHistory()
    e.fields.set('Title', 'old and new')
    expect(find('title:=old')).toEqual([])
    expect(find('title:=old', { history: true })).toEqual(['old and new'])
  })

  it('is the same as before for tags, words, and unknown fields', () => {
    add('a').tags = ['work']
    add('b').tags = ['workshop']
    add('=word')
    add('c', { Notes: 'see foo:=bar' })
    expect(find('tag:=work')).toEqual(find('tag:work'))
    expect(find('=word')).toEqual(['=word'])
    expect(find('foo:=bar')).toEqual(['c'])
  })

  it('finds a text that starts with = when quoted', () => {
    add('=x')
    add('a=x')
    expect(find('title:"=x"')).toEqual(['=x', 'a=x'])
    expect(find('title:==x')).toEqual(['=x'])
    expect(find('title:="=x"')).toEqual(['=x'])
  })

  it('leaves regular expressions and conditions as they were', () => {
    add('a=x')
    expect(find('title:=x', { regex: true })).toEqual(['a=x'])
    expect(parseQuery('title:="a b"', new Map(), false, false)).toEqual([
      { field: 'Title', value: '="a' },
      { field: null, value: 'b"' }
    ])
    expect(queryError('title:=(', { ...d, regex: true })).not.toBeNull()
    expect(queryError('title:=(', d)).toBeNull()
    expect(parseQuery('is:=weak', new Map(), false)).toEqual([{ field: null, value: 'is:=weak' }])
    expect(parseQuery('is:=weak', new Map([['is', 'is']]), false)).toEqual([{ field: 'is', value: 'weak', exact: true }])
  })

  it('can be pinned', () => {
    pinSearch(db, 'title:="My Bank"', d)
    expect(isPinned(db, 'title:="My Bank"')).toBe(true)
  })
})

describe('empty fields', () => {
  it('are found with "" only', () => {
    add('with')
    add('empty', { UserName: '' })
    add('missing').fields.delete('UserName')
    expect(find('user:=""')).toEqual(['empty', 'missing'])
    for (const q of ['user:=', 'user:""', 'user:']) expect(find(q)).toEqual([])
    expect(find('with user:=')).toEqual(['with'])
  })

  it('of a password, with the option', () => {
    add('with')
    add('without', { Password: secret('') })
    expect(find('pass:=""', { protectedFields: true })).toEqual(['without'])
    expect(find('pass:=""')).toEqual([])
  })

  it('of URLs, count the additional ones', () => {
    add('none', { URL: '' })
    add('additional', { URL: '', KP2A_URL: 'https://a.example' })
    add('all empty', { URL: '', KP2A_URL: '' })
    expect(find('url:=""')).toEqual(['all empty', 'none'])
  })

  it('of a custom field, need the field', () => {
    add('none')
    add('empty', { Key: '' })
    add('full', { Key: 'x' })
    expect(find('key:=""')).toEqual(['empty'])
  })

  it('of tags, are entries without any', () => {
    add('tagged').tags = ['x']
    add('untagged')
    expect(find('tag:=""')).toEqual(['untagged'])
  })
})
