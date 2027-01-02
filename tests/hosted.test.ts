import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as kdbxweb from 'kdbxweb'
import { HostedError, HostedStore, type Fetched } from '../src/main/hostedStore'
import { hostedLocation, hostedName, isKdbx4Argon2, parseVersion, versionLocation, type HostedState } from '../src/shared/hosted'

const ID = 'AbcdEfgh_0123456789-x'
const AT = hostedLocation(ID)

/** A KDBX 4 header with an Argon2id key derivation, then `text`: what the store checks, without a real database. */
function bytes(text: string, kdf = '9e298b1956db4773b23dfc3ec6f0a1e6'): Uint8Array {
  const dict = Buffer.concat([Buffer.from([0, 1, 0x42, 5, 0, 0, 0]), Buffer.from('$UUID'), Buffer.from([16, 0, 0, 0]), Buffer.from(kdf, 'hex'), Buffer.from([0])])
  const field = Buffer.alloc(5)
  field[0] = 11
  field.writeUInt32LE(dict.length, 1)
  return new Uint8Array(Buffer.concat([Buffer.from([0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5, 1, 0, 4, 0]), field, dict, Buffer.from([0, 0, 0, 0, 0]), Buffer.from(text)]))
}
const textOf = (b: ArrayBuffer | Uint8Array): string => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('latin1').split('\0').at(-1)!

/** The service: one database with its versions, which can be away, or lose an answer. */
class Service {
  version = 1
  data = bytes('one')
  readOnly = false
  gone = false
  away = false
  loseAnswer = false
  refuse = ''
  saves = 0
  asked = 0
  private ready(): void {
    this.asked++
    if (this.away) throw new HostedError('offline')
    if (this.gone) throw new HostedError('gone')
  }
  async fetch(_id: string, have: number | null): Promise<Fetched> {
    this.ready()
    const about = { name: 'Home', readOnly: this.readOnly }
    return have === this.version ? { kind: 'same', ...about } : { kind: 'file', version: this.version, data: this.data, ...about }
  }
  async save(_id: string, base: number, data: Uint8Array): Promise<number | 'conflict'> {
    this.ready()
    if (this.readOnly) throw new HostedError('plan')
    if (this.refuse) throw new HostedError('refused', this.refuse)
    if (base !== this.version) return 'conflict'
    this.saves++
    this.put(data)
    if (this.loseAnswer) {
      this.loseAnswer = false
      throw new HostedError('offline', 'timeout')
    }
    return this.version
  }
  put(data: Uint8Array): void {
    this.data = data
    this.version++
  }
}

let dir: string
let service: Service
let store: HostedStore
let account: { service: string; email: string } | null
let now: number
let told: HostedState[]

const open = async (): Promise<HostedStore> => {
  const s = new HostedStore({ dir, account: () => account, fetch: (id, have) => service.fetch(id, have), save: (id, base, data) => service.save(id, base, data), changed: (x) => (told = x), now: () => now })
  await s.load()
  return s
}
/** The window: what it has, merged as a database would be (the sorted words of both). */
class Window {
  words = new Set<string>()
  version: string | null = null
  constructor(private readonly s: HostedStore) {}
  async unlock(): Promise<boolean> {
    const r = await this.s.read(AT, null)
    this.words = new Set(textOf(r.data).split(' '))
    this.version = r.version
    return r.newer === true
  }
  async merge(): Promise<void> {
    const r = await this.s.read(AT, this.version)
    for (const w of textOf(r.data).split(' ')) this.words.add(w)
    this.version = r.version
  }
  text(): string {
    return [...this.words].sort().join(' ')
  }
  async save(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await this.merge()
      const r = await this.s.write(AT, bytes(this.text()), this.version)
      if ('version' in r) return void (this.version = r.version)
    }
    throw new Error('keeps changing')
  }
}
const state = (): HostedState => store.states()[0]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'keestore-hosted-'))
  service = new Service()
  account = { service: 'https://s', email: 'ada@example.org' }
  now = 1_000_000
  told = []
  store = await open()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('hosted databases (CR-100)', () => {
  it('open from the service, then from the copy when it is the same', async () => {
    const w = new Window(store)
    expect(await w.unlock()).toBe(false)
    expect([w.text(), w.version]).toEqual(['one', '1'])
    expect(state()).toMatchObject({ location: AT, name: 'Home', account: 'ada@example.org', status: 'saved', unsent: false })
    expect((await readdir(dir)).sort()).toEqual([`${ID}.kdbx`, 'index.json'])
    if (process.platform !== 'win32') expect((await stat(join(dir, `${ID}.kdbx`))).mode & 0o777).toBe(0o600)
    service.data = bytes('never asked for: the version is the same')
    await w.unlock()
    expect(w.text()).toBe('one')
  })

  it('save over the version read, and merge first when another device saved', async () => {
    const w = new Window(store)
    await w.unlock()
    w.words.add('two')
    await w.save()
    expect([textOf(service.data), service.version, w.version]).toEqual(['one two', 2, '2'])
    service.put(bytes('one two far'))
    expect(await store.write(AT, bytes('mine'), w.version)).toEqual({ conflict: true })
    w.words.add('mine')
    await w.save()
    expect([textOf(service.data), service.version]).toEqual(['far mine one two', 4])
  })

  it('open and save without the service, also after the app starts again, and send it later', async () => {
    const w = new Window(store)
    await w.unlock()
    service.away = true
    w.words.add('offline')
    await w.save()
    expect(w.version).toMatch(/^1\+[0-9a-f]{16}$/)
    expect(state()).toMatchObject({ status: 'offline', unsent: true })
    store = await open()
    const later = new Window(store)
    expect(await later.unlock()).toBe(false)
    expect(later.text()).toBe('offline one')
    service.away = false
    await store.check()
    expect([textOf(service.data), service.version]).toEqual(['offline one', 2])
    expect(state()).toMatchObject({ status: 'saved', unsent: false })
    later.words.add('more')
    await later.save()
    expect([textOf(service.data), service.version]).toEqual(['more offline one', 3])
  })

  it('lose nothing when both sides changed: open', async () => {
    const w = new Window(store)
    let changes = 0
    await w.unlock()
    store.watch(AT, () => changes++)
    service.away = true
    w.words.add('here')
    await w.save()
    service.away = false
    service.put(bytes('one there'))
    await store.check()
    expect(changes).toBe(1)
    expect(textOf(service.data)).toBe('one there')
    await w.save()
    expect([textOf(service.data), service.version]).toEqual(['here one there', 3])
    expect(await readdir(dir)).not.toContain(`${ID}.new.kdbx`)
  })

  it('lose nothing when both sides changed: locked meanwhile, or the app started again between the two', async () => {
    const w = new Window(store)
    await w.unlock()
    service.away = true
    w.words.add('here')
    await w.save()
    service.away = false
    service.put(bytes('one there'))
    await store.check()
    store = await open()
    const again = new Window(store)
    expect(await again.unlock()).toBe(true)
    expect(again.text()).toBe('here one')
    await again.merge()
    expect(again.text()).toBe('here one there')
    // Locked before the merged database was saved: the copy still has the changes of here.
    const third = new Window(store)
    expect(await third.unlock()).toBe(true)
    expect(third.text()).toBe('here one')
    await third.save()
    expect(textOf(service.data)).toBe('here one there')
  })

  it('never save over the other version by a window that did not get it', async () => {
    const w = new Window(store)
    await w.unlock()
    service.away = true
    w.words.add('here')
    await w.save()
    service.away = false
    service.put(bytes('one there'))
    await store.check()
    expect(await store.write(AT, bytes('x'), w.version)).toEqual({ conflict: true })
    expect(await store.write(AT, bytes('x'), '2')).toEqual({ conflict: true })
    expect(await store.write(AT, bytes('x'), null)).toEqual({ conflict: true })
    expect(textOf(service.data)).toBe('one there')
  })

  it('know a save whose answer was lost', async () => {
    const w = new Window(store)
    await w.unlock()
    w.words.add('two')
    service.loseAnswer = true
    await w.save()
    expect(state().unsent).toBe(true)
    now += 60_000
    await store.check()
    expect(state()).toMatchObject({ status: 'saved', unsent: false })
    expect([service.version, service.saves]).toEqual([2, 1])
  })

  it('keep and merge the newer copy when the service gives an older version, and say so', async () => {
    const w = new Window(store)
    await w.unlock()
    w.words.add('two')
    await w.save()
    w.words.add('three')
    await w.save()
    Object.assign(service, { version: 1, data: bytes('one old') })
    const again = new Window(store)
    expect(await again.unlock()).toBe(true)
    expect(again.text()).toBe('one three two')
    expect(state().older).toEqual({ seen: 3, got: 1 })
    await again.save()
    expect([textOf(service.data), service.version]).toEqual(['old one three two', 2])
    await store.dismissOlder(AT)
    expect(state().older).toBe(null)
  })

  it('are read only after the subscription, and open from the copy once deleted', async () => {
    const w = new Window(store)
    await w.unlock()
    service.readOnly = true
    await expect(store.write(AT, bytes('x'), '1')).rejects.toThrow(/Save As/)
    expect((await store.read(AT, null)).readOnly).toBe(true)
    expect(state().status).toBe('read-only')
    service.readOnly = false
    expect((await store.read(AT, null)).readOnly).toBe(false)
    service.gone = true
    const r = await store.read(AT, null)
    expect([textOf(r.data), r.readOnly, state().status]).toEqual(['one', true, 'gone'])
    await expect(store.write(AT, bytes('x'), '1')).rejects.toThrow(/deleted/)
  })

  it('say when the changes are refused, and keep them', async () => {
    const w = new Window(store)
    await w.unlock()
    service.refuse = 'too-big'
    await expect(store.write(AT, bytes('x'), '1')).rejects.toThrow()
    service.away = true
    now += 60_000
    w.words.add('big')
    await w.save()
    service.away = false
    await store.check()
    expect(state()).toMatchObject({ status: 'refused', unsent: true })
  })

  it('never leave this computer with a weak key derivation', async () => {
    const w = new Window(store)
    await w.unlock()
    await expect(store.write(AT, bytes('x', 'c9d9f39a628a4460bf740d08c18a4fea'), '1')).rejects.toThrow(/Argon2/)
    expect(service.saves).toBe(0)
  })

  it('wait for the account when signed out, and go when asked', async () => {
    const w = new Window(store)
    await w.unlock()
    account = null
    w.words.add('two')
    await w.save()
    expect(state()).toMatchObject({ status: 'signed-out', unsent: true })
    const before = service.asked
    await store.check()
    expect(service.asked).toBe(before)
    expect(store.unsent()).toEqual(['Home'])
    expect(await store.forget((_l, k) => !k.unsent)).toEqual([])
    expect(await store.forget(() => true)).toEqual([AT])
    expect(await readdir(dir)).toEqual(['index.json'])
    await expect(store.read(AT, null)).rejects.toThrow(/signed in/)
  })

  it('take a copy written just before the app stopped as changes to send', async () => {
    await new Window(store).unlock()
    await writeFile(join(dir, `${ID}.kdbx`), bytes('one crash'))
    store = await open()
    await store.check()
    await new Window(store).unlock()
    expect([textOf(service.data), service.version]).toEqual(['one crash', 2])
  })

  it('come back when their copy was deleted from the disk', async () => {
    await new Window(store).unlock()
    await rm(join(dir, `${ID}.kdbx`))
    const w = new Window(store)
    await w.unlock()
    expect(w.text()).toBe('one')
  })

  it('are not asked about when none is open and nothing waits; nor waited for right after a failure', async () => {
    const w = new Window(store)
    await w.unlock()
    let before = service.asked
    await store.check()
    expect(service.asked).toBe(before)
    service.away = true
    await w.save()
    before = service.asked
    await w.save()
    expect(service.asked).toBe(before)
    now += 30_000
    await w.save()
    expect(service.asked).toBeGreaterThan(before)
  })

  it('tell the windows, and remember what the service offers', async () => {
    store.setOffered('https://s', true)
    await new Window(store).unlock()
    await store.check()
    expect(told.map((s) => s.name)).toEqual(['Home'])
    await new Promise((r) => setTimeout(r, 30))
    expect((await open()).offers('https://s')).toBe(true)
    expect(JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')).v).toBe(1)
  })
})

describe('versions of hosted databases (CR-100)', () => {
  it('have a location of their own', () => {
    expect(versionLocation(AT, 12)).toBe(`keestore-version://${ID}/12`)
    expect(parseVersion(versionLocation(AT, 12))).toEqual({ database: AT, n: 12 })
    for (const bad of [AT, `keestore-version://${ID}/0`, `keestore-version://${ID}/1/2`, 'keestore-version://../3', '/a/b.kdbx', null]) expect(parseVersion(bad)).toBe(null)
  })

  it('a restore is told at once to the windows that have it open; a rename to all', async () => {
    const w = new Window(store)
    await w.unlock()
    let changes = 0
    store.watch(AT, () => changes++)
    service.put(bytes('older'))
    await store.refresh(AT)
    expect(changes).toBe(1)
    const r = await store.read(AT, w.version)
    expect([textOf(r.data), r.version, r.newer]).toEqual(['older', '2', undefined])
    await store.renamed(AT, 'Flat')
    expect(told[0].name).toBe('Flat')
  })
})

describe('what may be sent (CR-100)', () => {
  it('a KDBX 4 database with Argon2, as its header says', async () => {
    const make = async (kdf: string, version?: 3): Promise<Uint8Array> => {
      kdbxweb.CryptoEngine.setArgon2Impl(async () => new ArrayBuffer(32))
      const db = kdbxweb.Kdbx.create(new kdbxweb.Credentials(kdbxweb.ProtectedValue.fromString('x')), 'T')
      if (version) db.setVersion(version)
      else db.setKdf(kdf)
      return new Uint8Array(await db.save())
    }
    expect(isKdbx4Argon2(await make(kdbxweb.Consts.KdfId.Argon2id))).toBe(true)
    expect(isKdbx4Argon2(await make(kdbxweb.Consts.KdfId.Argon2d))).toBe(true)
    expect(isKdbx4Argon2(await make(kdbxweb.Consts.KdfId.Aes))).toBe(false)
    expect(isKdbx4Argon2(await make('', 3))).toBe(false)
    const whole = bytes('x')
    for (let n = 0; n < 50; n++) expect(isKdbx4Argon2(whole.subarray(0, n))).toBe(false)
  })

  it('names as the service takes them', () => {
    expect(hostedName('  Maison\n été ')).toBe('Maison  été')
    expect([...hostedName('🏠'.repeat(120))].length).toBe(100)
    expect(hostedName(null)).toBe('')
  })
})
