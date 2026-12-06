import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileProvider, providerFor, registerProvider, type StorageProvider } from '../src/main/storage'

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const text = (b: ArrayBuffer): string => new TextDecoder().decode(b)

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'keestore-storage-'))
})
afterAll(async () => {
  await chmod(join(dir, 'locked'), 0o755).catch(() => undefined)
  await rm(dir, { recursive: true, force: true })
})

describe('file provider (CR-047)', () => {
  it('reads the bytes, a version and whether the file is writable', async () => {
    const p = join(dir, 'a.kdbx')
    await writeFile(p, 'one')
    const r = await fileProvider.read(p)
    expect(text(r.data)).toBe('one')
    expect(r.version).toMatch(/^\d+-3$/)
    expect(r.readOnly).toBe(false)
    expect(fileProvider.name(p)).toBe('a.kdbx')
  })

  it('writes over the version it read, through a temporary file, and returns the new version', async () => {
    const p = join(dir, 'b.kdbx')
    await writeFile(p, 'one')
    const { version } = await fileProvider.read(p)
    const w = await fileProvider.write(p, bytes('two!'), version)
    expect(w).toEqual({ version: expect.stringMatching(/-4$/) })
    expect(await readFile(p, 'utf8')).toBe('two!')
    expect((await readdir(dir)).some((f) => f.endsWith('.keestore-tmp'))).toBe(false)
  })

  it('refuses to write over a copy changed since it was read, and leaves it as it is', async () => {
    const p = join(dir, 'c.kdbx')
    await writeFile(p, 'one')
    const { version } = await fileProvider.read(p)
    // Another computer changed it meanwhile (a later date, through a cloud drive).
    await writeFile(p, 'other')
    const later = new Date(Date.now() + 5000)
    await utimes(p, later, later)
    expect(await fileProvider.write(p, bytes('mine'), version)).toEqual({ conflict: true })
    expect(await readFile(p, 'utf8')).toBe('other')
  })

  it('writes whatever is there without a version (a new file), and recreates a file deleted elsewhere', async () => {
    const p = join(dir, 'd.kdbx')
    await writeFile(p, 'old')
    expect('version' in (await fileProvider.write(p, bytes('new'), null))).toBe(true)
    expect(await readFile(p, 'utf8')).toBe('new')
    const { version } = await fileProvider.read(p)
    await rm(p)
    expect('version' in (await fileProvider.write(p, bytes('again'), version))).toBe(true)
    expect(await readFile(p, 'utf8')).toBe('again')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says read only for a file or a folder without write permission', async () => {
    const p = join(dir, 'e.kdbx')
    await writeFile(p, 'x')
    await chmod(p, 0o444)
    expect((await fileProvider.read(p)).readOnly).toBe(true)
    await chmod(p, 0o644)

    const locked = join(dir, 'locked')
    await rm(locked, { recursive: true, force: true })
    await mkdir(locked)
    const q = join(locked, 'f.kdbx')
    await writeFile(q, 'x')
    await chmod(locked, 0o555)
    expect((await fileProvider.read(q)).readOnly).toBe(true)
    await chmod(locked, 0o755)
  })

  it('tells when the file changes, until it stops watching', async () => {
    const p = join(dir, 'g.kdbx')
    await writeFile(p, 'one')
    let calls = 0
    const stop = fileProvider.watch(p, () => calls++)
    await new Promise((r) => setTimeout(r, 300))
    await writeFile(p, 'longer content')
    const until = Date.now() + 8000
    while (!calls && Date.now() < until) await new Promise((r) => setTimeout(r, 200))
    stop()
    expect(calls).toBeGreaterThan(0)
  }, 12000)
})

describe('providers by location (CR-047)', () => {
  it('gives paths to the file provider, Windows paths included', () => {
    expect(providerFor('/Users/me/Vault.kdbx')).toBe(fileProvider)
    expect(providerFor('C:\\Users\\me\\Vault.kdbx')).toBe(fileProvider)
    expect(providerFor('\\\\server\\share\\Vault.kdbx')).toBe(fileProvider)
  })

  it('has no provider for an address until one is registered, which then serves it', async () => {
    expect(() => providerFor('memory://team/Vault.kdbx')).toThrow()
    const store = new Map<string, { data: Uint8Array; version: number }>()
    const memory: StorageProvider = {
      handles: (l) => l.startsWith('memory://'),
      name: (l) => l.split('/').pop()!,
      async read(l) {
        const s = store.get(l)!
        return { data: s.data.slice().buffer, version: String(s.version), readOnly: false }
      },
      async write(l, data, expected) {
        const s = store.get(l)
        if (s && expected !== null && String(s.version) !== expected) return { conflict: true }
        const version = (s?.version ?? 0) + 1
        store.set(l, { data: data.slice(), version })
        return { version: String(version) }
      },
      watch: () => () => undefined
    }
    registerProvider(memory)
    const l = 'memory://team/Vault.kdbx'
    expect(providerFor(l)).toBe(memory)
    expect(providerFor('/still/a/file.kdbx')).toBe(fileProvider)
    await memory.write(l, bytes('v1'), null)
    const r = await providerFor(l).read(l)
    expect(text(r.data)).toBe('v1')
    expect(await memory.write(l, bytes('v2'), '0')).toEqual({ conflict: true })
    expect(await memory.write(l, bytes('v2'), r.version)).toEqual({ version: '2' })
  })
})
