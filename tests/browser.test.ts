import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import {
  addConnection,
  addLogin,
  BROWSER_GROUP_NAME,
  browserConnections,
  createGroupPath,
  databaseHash,
  findEntryByHex,
  findLogins,
  groupTree,
  isConnected,
  loginJson,
  rememberAccess,
  removeConnection,
  updateLogin,
  urlMatchScore,
  uuidFromHex,
  uuidHex
} from '../src/renderer/src/kdbx/browser'
import { addEntry, createDatabase, fieldText, openDatabase, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function login(db: kdbxweb.Kdbx, title: string, url: string, user = 'u'): kdbxweb.KdbxEntry {
  const e = addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', title)
  e.fields.set('URL', url)
  e.fields.set('UserName', user)
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString('pw'))
  return e
}

describe('URL matching', () => {
  it('ranks exact URLs, paths, hosts and parent domains', () => {
    const site = 'https://login.example.com/signin?x=1'
    expect(urlMatchScore('https://login.example.com/signin', site)).toBe(100)
    expect(urlMatchScore('https://login.example.com/sign', site)).toBe(90)
    expect(urlMatchScore('login.example.com', site)).toBe(80)
    expect(urlMatchScore('example.com', site)).toBe(60)
    expect(urlMatchScore('http://login.example.com', site)).toBe(0) // explicit scheme must match
    expect(urlMatchScore('notexample.com', site)).toBe(0)
    expect(urlMatchScore('https://login.example.com:8443', site)).toBe(0)
    expect(urlMatchScore('', site)).toBe(0)
  })
})

describe('browser logins', () => {
  it('asks first, then remembers allow and deny decisions per host', () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const gh = login(db, 'GitHub', 'https://github.com')
    const ghWork = login(db, 'GitHub work', 'github.com', 'work')
    login(db, 'Other', 'https://gitlab.com')
    const expired = login(db, 'Old GitHub', 'github.com')
    expired.times.expires = true
    expired.times.expiryTime = new Date(Date.now() - 1000)
    const binned = login(db, 'Deleted', 'github.com')
    removeItem(db, binned)

    let m = findLogins(db, 'https://github.com/login', '')
    expect(m.allowed).toEqual([])
    expect(m.toConfirm.map((e) => fieldText(e, 'Title'))).toEqual(['GitHub', 'GitHub work'])

    rememberAccess(gh, [m.siteHost], true)
    rememberAccess(ghWork, [m.siteHost], false)
    m = findLogins(db, 'https://github.com/login', '')
    expect(m.allowed).toEqual([gh])
    expect(m.toConfirm).toEqual([])

    const json = loginJson(gh)
    expect(json).toMatchObject({ login: 'u', password: 'pw', name: 'GitHub', group: 'T' })
    expect(json.uuid).toMatch(/^[0-9a-f]{32}$/)
    expect(findEntryByHex(db, json.uuid as string)).toBe(gh)
  })

  it('stores access decisions where KeePassXC reads them', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = login(db, 'GitHub', 'github.com')
    rememberAccess(e, ['github.com'], true)
    const re = await openDatabase(await saveDatabase(db), 'pw')
    const value = re.getDefaultGroup().entries[0].customData?.get('KeePassXC-Browser Settings')?.value
    expect(JSON.parse(value!)).toEqual({ Allow: ['github.com'], Deny: [], Realm: '' })
  })

  it('adds new logins to the KeePassXC-Browser group and updates existing ones with history', () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = addLogin(db, { url: 'https://shop.example.com/login', login: 'me', password: 'secret' })
    expect(e.parentGroup?.name).toBe(BROWSER_GROUP_NAME)
    expect(fieldText(e, 'Title')).toBe('shop.example.com')
    const again = addLogin(db, { url: 'https://other.example.com', login: 'me', password: 'x' })
    expect(again.parentGroup).toBe(e.parentGroup)

    expect(updateLogin(e, 'me', 'secret')).toBe(false)
    expect(updateLogin(e, 'me', 'new secret')).toBe(true)
    expect(fieldText(e, 'Password')).toBe('new secret')
    expect(e.history.length).toBe(1)

    const target = createGroupPath(db, 'Internet/Shops')
    expect(createGroupPath(db, 'Internet/Shops')).toBe(target)
    const inGroup = addLogin(db, { url: 'https://a.com', login: 'a', password: 'b', groupUuid: uuidHex(target.uuid) })
    expect(inGroup.parentGroup).toBe(target)
    const tree = groupTree(db)
    expect(tree[0].children.map((c) => c.name)).toContain('Internet')
  })
})

describe('browser connections', () => {
  it('stores keys in the database and recognises them', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    addConnection(db, 'chrome-laptop', 'PUBKEY')
    const re = await openDatabase(await saveDatabase(db), 'pw')
    expect(browserConnections(re).map((c) => [c.id, c.key])).toEqual([['chrome-laptop', 'PUBKEY']])
    expect(isConnected(re, [{ id: 'chrome-laptop', key: 'PUBKEY' }])).toBe(true)
    expect(isConnected(re, [{ id: 'chrome-laptop', key: 'OTHER' }])).toBe(false)
    removeConnection(re, 'chrome-laptop')
    expect(browserConnections(re)).toEqual([])
  })

  it('computes the database hash like KeePassXC (SHA-256 of the root UUID in hex)', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const hex = uuidHex(db.getDefaultGroup().uuid)
    expect(uuidFromHex(hex)?.id).toBe(db.getDefaultGroup().uuid.id)
    const expected = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(hex)))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    expect(await databaseHash(db)).toBe(expected)
  })
})
