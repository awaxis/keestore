import { FieldRefs } from '../src/renderer/src/kdbx/fieldRefs'
import { describe, expect, it } from 'vitest'
import * as kdbxweb from 'kdbxweb'
import {
  addConnection,
  addLogin,
  codeFor,
  BROWSER_GROUP_NAME,
  browserConnections,
  createGroupPath,
  databaseHash,
  findEntryByHex,
  findLogins,
  groupTree,
  isConnected,
  loginJson,
  releaseEntry,
  removeConnection,
  updateLogin,
  urlMatchScore,
  uuidFromHex,
  uuidHex
} from '../src/renderer/src/kdbx/browser'
import { addEntry, createDatabase, fieldText, mergeFromDisk, openDatabase, removeItem, saveDatabase } from '../src/renderer/src/kdbx/database'
import { sanitizeDecisions } from '../src/shared/api'
import { decisionId } from '../src/renderer/src/kdbx/browserAccess'

const fastKdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }

function login(db: kdbxweb.Kdbx, title: string, url: string, user = 'u'): kdbxweb.KdbxEntry {
  const e = addEntry(db, db.getDefaultGroup())
  e.fields.set('Title', title)
  e.fields.set('URL', url)
  e.fields.set('UserName', user)
  e.fields.set('Password', kdbxweb.ProtectedValue.fromString('pw'))
  return e
}

/** A decision as KeePassXC stores it in the entry. */
function setAccess(e: kdbxweb.KdbxEntry, Allow: string[], Deny: string[]): void {
  e.customData = new Map([['KeePassXC-Browser Settings', { value: JSON.stringify({ Allow, Deny, Realm: '' }) }]])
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
  it('asks first, then follows the decisions remembered on this computer, per host', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const gh = login(db, 'GitHub', 'https://github.com')
    const ghWork = login(db, 'GitHub work', 'github.com', 'work')
    login(db, 'Other', 'https://gitlab.com')
    const expired = login(db, 'Old GitHub', 'github.com')
    expired.times.expires = true
    expired.times.expiryTime = new Date(Date.now() - 1000)
    const binned = login(db, 'Deleted', 'github.com')
    removeItem(db, binned)

    let m = await findLogins(db, 'https://github.com/login', '')
    expect(m.allowed).toEqual([])
    expect(m.toConfirm.map((e) => fieldText(e, 'Title'))).toEqual(['GitHub', 'GitHub work'])

    const before = gh.customData
    const decisions = { [await decisionId(db, gh, m.siteHost)]: true, [await decisionId(db, ghWork, m.siteHost)]: false }
    m = await findLogins(db, 'https://github.com/login', '', decisions)
    expect(gh.customData).toBe(before) // nothing written to the database
    expect(m.allowed).toEqual([gh])
    expect(m.toConfirm).toEqual([])
    // Settings → Return expired logins (CR-060): the expired one is offered too.
    expect((await findLogins(db, 'https://github.com/login', '', decisions, true)).toConfirm).toEqual([expired])

    const json = await loginJson(gh, new FieldRefs(db))
    expect(json).toMatchObject({ login: 'u', password: 'pw', name: 'GitHub', group: 'T' })
    expect(json.uuid).toMatch(/^[0-9a-f]{32}$/)
    expect(findEntryByHex(db, json.uuid as string)).toBe(gh)
  })

  it('honours decisions stored in the database, unless this computer decided otherwise', async () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = login(db, 'GitHub', 'github.com')
    setAccess(e, ['github.com'], [])
    const url = 'https://github.com/login'
    expect((await findLogins(db, url, url)).allowed).toEqual([e])
    const denied = await findLogins(db, url, url, { [await decisionId(db, e, 'github.com')]: false })
    expect([denied.allowed, denied.toConfirm]).toEqual([[], []])
    // The form sends the login to another site, which nobody allowed yet: ask.
    expect((await findLogins(db, url, 'https://evil.test/')).toConfirm).toEqual([e])
  })

  it('adds new logins to the KeePassXC-Browser group and updates existing ones with history', () => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = addLogin(db, { url: 'https://shop.example.com/login', login: 'me', password: 'secret' })
    expect(e.parentGroup?.name).toBe(BROWSER_GROUP_NAME)
    expect(fieldText(e, 'Title')).toBe('shop.example.com')
    const again = addLogin(db, { url: 'https://other.example.com', login: 'me', password: 'x' })
    expect(again.parentGroup).toBe(e.parentGroup)

    expect(updateLogin(e, 'me', 'secret', new FieldRefs(db))).toBe(false)
    expect(updateLogin(e, 'me', 'new secret', new FieldRefs(db))).toBe(true)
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

describe('merging access decisions stored in the database', () => {
  const entry = (db: kdbxweb.Kdbx): kdbxweb.KdbxEntry => db.getDefaultGroup().entries[0]
  const access = (db: kdbxweb.Kdbx): { Allow: string[]; Deny: string[] } => JSON.parse(entry(db).customData!.get('KeePassXC-Browser Settings')!.value!)
  async function twoCopies(): Promise<[kdbxweb.Kdbx, kdbxweb.Kdbx]> {
    const db = createDatabase('T', 'pw', null, fastKdf)
    login(db, 'GitHub', 'github.com')
    const file = await saveDatabase(db)
    return [await openDatabase(file, 'pw'), await openDatabase(file, 'pw')]
  }

  it('combines both sides when the entry has the same date', async () => {
    const [here, there] = await twoCopies()
    setAccess(entry(here), ['a.com', 'x.com'], [])
    setAccess(entry(there), ['b.com'], ['x.com'])
    await mergeFromDisk(here, await saveDatabase(there))
    expect(access(here).Allow.sort()).toEqual(['a.com', 'b.com'])
    expect(access(here).Deny).toEqual(['x.com']) // no way to tell which is newer: deny
  })

  it('keeps a decision made on one side only', async () => {
    const [here, there] = await twoCopies()
    setAccess(entry(there), ['b.com'], [])
    await mergeFromDisk(here, await saveDatabase(there))
    expect(access(here).Allow).toEqual(['b.com'])
  })

  it('keeps a newer password, and the most recent decision', async () => {
    const [here, there] = await twoCopies()
    setAccess(entry(here), ['a.com'], ['x.com'])
    setAccess(entry(there), ['x.com'], [])
    entry(there).fields.set('Password', kdbxweb.ProtectedValue.fromString('new'))
    entry(there).times.lastModTime = new Date(Date.now() + 5000)
    await mergeFromDisk(here, await saveDatabase(there))
    expect(fieldText(entry(here), 'Password')).toBe('new')
    expect(access(here).Allow.sort()).toEqual(['a.com', 'x.com'])
    expect(access(here).Deny).toEqual([])
  })
})

it('keeps only valid decisions from the settings file', () => {
  const id = 'a'.repeat(64)
  expect(sanitizeDecisions({ [id]: true, short: true, ['b'.repeat(64)]: 'yes' })).toEqual({ [id]: true })
  expect(sanitizeDecisions(null)).toEqual({})
})

describe('one-time codes', () => {
  const key = { id: 'b', key: 'k' }
  const setup = (): { db: kdbxweb.Kdbx; e: kdbxweb.KdbxEntry; hex: string } => {
    const db = createDatabase('T', 'pw', null, fastKdf)
    const e = login(db, 'A', 'https://a.com')
    e.fields.set('otp', kdbxweb.ProtectedValue.fromString('GEZDGNBVGY3TQOJQ'))
    addConnection(db, 'b', 'k')
    return { db, e, hex: uuidHex(e.uuid) }
  }

  it('are in the login only when set up', async () => {
    const { db, e } = setup()
    expect((await loginJson(e, new FieldRefs(db))).totp).toMatch(/^\d{6}$/)
    expect('totp' in (await loginJson(login(db, 'B', 'https://b.com'), new FieldRefs(db)))).toBe(false)
  })

  it('go only to a connection that received the entry', async () => {
    const { db, e, hex } = setup()
    addConnection(db, 'c', 'k2')
    expect(await codeFor(db, [key], hex)).toBeNull()
    releaseEntry(db, [key, { id: 'x', key: 'forged' }], e)
    expect(await codeFor(db, [key], hex)).toMatch(/^\d{6}$/)
    expect(await codeFor(db, [{ id: 'c', key: 'k2' }], hex)).toBeNull()
    expect(await codeFor(db, [{ id: 'x', key: 'forged' }], hex)).toBeNull()
    expect(await codeFor(db, [key], 'nope')).toBeNull()
    expect(await codeFor(db, [key], uuidHex(login(db, 'B', 'https://a.com').uuid))).toBeNull()
  })

  it('stop when the entry or the connection is withdrawn', async () => {
    const withdraw: ((s: ReturnType<typeof setup>) => void)[] = [
      (s) => removeItem(s.db, s.e),
      (s) => (s.e.customData = new Map([['BrowserHideEntry', { value: 'true' }]])),
      (s) => {
        s.e.times.expires = true
        s.e.times.expiryTime = new Date(0)
      },
      (s) => removeConnection(s.db, 'b'),
      (s) => s.e.fields.delete('otp')
    ]
    for (const act of withdraw) {
      const s = setup()
      releaseEntry(s.db, [key], s.e)
      act(s)
      expect(await codeFor(s.db, [key], s.hex)).toBeNull()
    }
    // An expired entry still gives its code when expired logins are returned (CR-060).
    const s = setup()
    releaseEntry(s.db, [key], s.e)
    withdraw[2](s)
    expect(await codeFor(s.db, [key], s.hex, true)).not.toBeNull()
  })

  it('end when the database is locked', async () => {
    const { db, e, hex } = setup()
    releaseEntry(db, [key], e)
    const again = await openDatabase(await saveDatabase(db), 'pw', null)
    expect(await codeFor(again, [key], hex)).toBeNull()
  })
})
