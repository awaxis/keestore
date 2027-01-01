import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineResult } from '../src/shared/api'
import type { EngineRequest } from '../src/shared/engine'

type Handler = (e: unknown, ...args: unknown[]) => Promise<unknown>
const handlers = new Map<string, Handler>()
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } }))

const { registerVaultSecrets } = await import('../src/main/vaultSecrets')

const MAIN = { main: true }
const OTHER = { main: false }
const dir = mkdtempSync(join(tmpdir(), 'keestore-vault-secrets-'))
const chosenKeyFile = join(dir, 'chosen.keyx')
writeFileSync(chosenKeyFile, 'key file bytes')
const csvFile = join(dir, 'export.csv')
writeFileSync(csvFile, 'title,password\nA,secret\n')
let exportChoice: string | null = null
let importChoice: string | null = null
let passkeyChoice: string[] = []
const passkeyAsked: boolean[] = []

let asked: EngineRequest[]
let askedAs: (string | undefined)[]
let answers: Partial<Record<string, (r: EngineRequest) => EngineResult>>
let copied: { text: string; secret: boolean }[]
let afterCopies = 0
let used: string[]
let typed: unknown[]
let kept: { doc: string; secret: string; at?: number }[]
let touch: { secret: Buffer; at: number } | { cancelled: true } | { refused: true; left: number }
let touchOn: boolean
let agent: { ok: true; keys: number } | { ok: false; message: string }
let added: { owner: string; again: boolean }[]

const ok = (value: unknown): EngineResult => ({ ok: true, value })
const call = (channel: string, ...args: unknown[]): Promise<unknown> => handlers.get(channel)!(MAIN, ...args)

beforeEach(() => {
  handlers.clear()
  asked = []
  askedAs = []
  answers = {}
  copied = []
  afterCopies = 0
  used = []
  typed = []
  kept = []
  touchOn = true
  touch = { secret: Buffer.from('touch key'), at: 1000 }
  agent = { ok: true, keys: 0 }
  added = []
  registerVaultSecrets({
    ask: async (r, as) => {
      asked.push(r)
      askedAs.push(as)
      return answers[r.action]?.(r) ?? { ok: false, error: 'unknown-item' }
    },
    windowOf: (e) => ((e as unknown as { main: boolean }).main ? { key: 'w1' } : null),
    shareKey: () => null,
    touchIdOn: () => touchOn,
    sshAgentOn: () => true,
    copySecret: async (text) => void copied.push({ text, secret: true }),
    copyText: async (text) => void copied.push({ text, secret: false }),
    afterCopy: () => void afterCopies++,
    used: (entry) => void used.push(entry),
    typeSteps: async (steps) => (typed.push(steps), 'done'),
    ssh: {
      status: async () => agent,
      info: async () => ({ type: 'ssh-ed25519', bits: 256, fingerprint: 'SHA256:x', publicKey: 'ssh-ed25519 AAAA', encrypted: false, oldEncryption: false, comment: '', state: 'absent' }),
      add: async (owner, _file, _passphrase, o) => (added.push({ owner, again: o.again }), true),
      remove: async () => undefined
    },
    quickUnlock: {
      keep: (doc, secret, at) => void kept.push({ doc, secret: secret.toString(), at }),
      open: async () => touch
    },
    keyFilePath: (path, db) => {
      if (path === chosenKeyFile && (db === null || db === '/db.kdbx')) return chosenKeyFile
      throw new Error('not chosen')
    },
    chooseImportFile: async () => importChoice,
    chooseExportPath: async () => exportChoice,
    choosePasskeyFiles: async (_e, several) => (passkeyAsked.push(several), passkeyChoice)
  })
})

describe('main process: exports (CR-066)', () => {
  const options = { format: 'csv', scope: { kind: 'database' }, recycleBin: false, csv: { style: 'browser', customFields: false, tags: false, expiry: false, urls: false } }
  const csv = 'name,url,username,password,note\nA,,,export-secret-1,\n'
  beforeEach(() => {
    answers.exportCount = () => ok({ entries: 1, groups: 0 })
    answers.exportData = () => ok({ data: new TextEncoder().encode(csv).buffer, entries: 1 })
    answers.checkKey = (r) => ok((r as { password: string | null; key: ArrayBuffer | null }).password === 'master' || (r as { key: ArrayBuffer | null }).key !== null)
    answers.exportKept = () => ok('kept-id')
  })

  it('asks the master key again before a clear export, and writes the file only the user can read', async () => {
    exportChoice = join(dir, 'clear.csv')
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: null, auth: null })).toEqual({ wrongKey: true })
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: null, auth: { password: 'nope', keyFile: null } })).toEqual({ wrongKey: true })
    expect(asked.some((r) => r.action === 'exportData')).toBe(false)
    const done = await call('vault:export', { doc: 'd', name: 'Vault', options, zip: null, auth: { password: 'master', keyFile: { path: chosenKeyFile, db: null } } })
    expect(done).toEqual({ path: exportChoice, entries: 1, encrypted: false, kept: null })
    expect(readFileSync(exportChoice, 'utf8')).toBe(csv)
    expect(statSync(exportChoice).mode & 0o777).toBe(0o600)
    const check = asked.find((r) => r.action === 'checkKey' && (r as { password: string | null }).password === 'master') as Extract<EngineRequest, { action: 'checkKey' }>
    expect(new TextDecoder().decode(check.keyFile!)).toBe('key file bytes')
    // The window only learns where the file went.
    expect(JSON.stringify(done)).not.toContain('export-secret-1')
  })

  it('takes the finger instead, and keeps the Touch ID key as it was', async () => {
    exportChoice = join(dir, 'touch.csv')
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: null, auth: { touchId: true } })).toMatchObject({ encrypted: false })
    expect(kept).toEqual([{ doc: 'd', secret: 'touch key', at: 1000 }])
    touch = { cancelled: true }
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: null, auth: { touchId: true } })).toEqual({ touch: 'cancelled' })
  })

  it('writes an encrypted ZIP without asking the master key, and keeps its password in a new entry if asked', async () => {
    exportChoice = join(dir, 'export.zip')
    const done = await call('vault:export', { doc: 'd', name: 'Vault', options, zip: { password: 'zip-pw', keep: true }, auth: null })
    expect(done).toEqual({ path: exportChoice, entries: 1, encrypted: true, kept: 'kept-id' })
    expect(asked.some((r) => r.action === 'checkKey')).toBe(false)
    const zip = readFileSync(exportChoice)
    expect(zip.readUInt32LE(0)).toBe(0x04034b50)
    expect(zip.includes(Buffer.from('export-secret-1'))).toBe(false)
    expect(zip.includes(Buffer.from('Vault export.csv'))).toBe(true)
    expect(asked.find((r) => r.action === 'exportKept')).toMatchObject({ file: 'export.zip', path: exportChoice, password: 'zip-pw' })
  })

  it('writes nothing when the save dialog is cancelled, and refuses an empty ZIP password', async () => {
    exportChoice = null
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: { password: 'x', keep: false }, auth: null })).toBeNull()
    expect(asked.some((r) => r.action === 'exportData')).toBe(false)
    expect(await call('vault:export', { doc: 'd', name: 'Vault', options, zip: { password: '', keep: false }, auth: null })).toMatchObject({ error: expect.any(String) })
    expect(existsSync(join(dir, 'never.zip'))).toBe(false)
    await expect(handlers.get('vault:export')!(OTHER, { doc: 'd' })).rejects.toThrow()
  })
})

describe('main process: files to import (CR-063)', () => {
  it('reads the file chosen and hands it to the vault for the window that asked; the window gets the token only', async () => {
    importChoice = csvFile
    answers.importLoad = (r) => ok({ token: 'tok', name: (r as { name: string }).name, size: (r as { files: { data: ArrayBuffer }[] }).files[0].data.byteLength })
    expect(await call('vault:import-file', 'csv')).toEqual({ token: 'tok', name: 'export.csv', size: 24 })
    const load = asked.find((r) => r.action === 'importLoad') as Extract<EngineRequest, { action: 'importLoad' }>
    expect(load.kind).toBe('csv')
    expect(new TextDecoder().decode(load.files[0].data)).toBe('title,password\nA,secret\n')
    expect(askedAs.at(-1)).toBe('w1')
  })

  it('answers null when the dialog is cancelled or the kind is unknown, and refuses other senders', async () => {
    importChoice = null
    expect(await call('vault:import-file', 'csv')).toBeNull()
    importChoice = csvFile
    expect(await call('vault:import-file', 'xml')).toBeNull()
    await expect(handlers.get('vault:import-file')!(OTHER, 'csv')).rejects.toThrow()
    expect(asked).toEqual([])
  })

  it('says when the file cannot be read', async () => {
    importChoice = join(dir, 'gone.csv')
    expect(await call('vault:import-file', 'csv')).toEqual({ error: expect.stringContaining('gone.csv') })
  })
})

describe('main process: secrets from the vault (CR-057 part 3)', () => {
  it('answers KeeStore windows only, and asks the vault for the window that sent the message (CR-059)', async () => {
    await expect(handlers.get('vault:copy')!(OTHER, 'd', 'e', 'Password')).rejects.toThrow()
    expect(asked).toEqual([])
    await call('vault:copy', 'd', 'e', 'Password')
    expect(askedAs.length).toBeGreaterThan(0)
    expect(askedAs.every((as) => as === 'w1')).toBe(true)
  })

  it('copies as a secret what the vault says is one, and one-time codes', async () => {
    answers.itemsInfo = (r) => ok((r as { ids: string[] }).ids.filter((id) => id !== 'gone').map((id) => ({ id, name: '', permanent: false })))
    answers.forClipboard = (r) => ok((r as { field: string }).field === 'Password' ? { text: 'pw-1', secret: true } : { text: 'sam', secret: false })
    answers.totp = () => ok({ code: '123456', period: 30, steam: false })
    expect(await call('vault:copy', 'd', 'e', 'Password')).toBe('copied')
    expect(await call('vault:copy', 'd', 'e', 'UserName')).toBe('copied')
    expect(await call('vault:copy', 'd', 'e', 'totp')).toBe('copied')
    expect(copied).toEqual([
      { text: 'pw-1', secret: true },
      { text: 'sam', secret: false },
      { text: '123456', secret: true }
    ])
    // Hide the window after copying (CR-060): told after each copy, not when there was nothing to copy.
    expect(afterCopies).toBe(3)
    expect(used).toHaveLength(3)
    answers.forClipboard = () => ok({ text: '', secret: false })
    expect(await call('vault:copy', 'd', 'e', 'URL')).toBe('empty')
    expect(afterCopies).toBe(3)
    expect(used).toHaveLength(3)
    delete answers.forClipboard
    expect(await call('vault:copy', 'd', 'e', 'Password')).toBe('empty')
    expect(asked.at(-1)).toMatchObject({ action: 'forClipboard', version: null })
    expect(await call('vault:copy', 'd', 'gone', 'Password')).toBe('gone')
    expect(asked.at(-1)).toMatchObject({ action: 'itemsInfo', ids: ['gone'] })
  })

  it('types the steps the vault gives, and says when auto-type is off or the entry gone', async () => {
    answers.autoType = () => ok({ steps: [{ text: 'sam' }] })
    expect(await call('vault:auto-type', 'd', 'e', null)).toBe('done')
    expect(used).toEqual(['e'])
    expect(typed).toEqual([[{ text: 'sam' }]])
    answers.autoType = () => ok({ off: true })
    expect(await call('vault:auto-type', 'd', 'e', '{PASSWORD}')).toBe('off')
    expect(asked.at(-1)).toMatchObject({ sequence: '{PASSWORD}', window: null })
    delete answers.autoType
    expect(await call('vault:auto-type', 'd', 'e', null)).toBe('gone')
    expect(used).toEqual(['e'])
  })

  it('unlocks with a key file it reads itself, keeps the new master key, and gives the window none', async () => {
    answers.open = () => ok({ doc: 'd', root: 'r', expanded: [], key: new Uint8Array([1, 2, 3]).buffer })
    const reply = (await call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: 'pw', keyFile: { path: chosenKeyFile, db: '/db.kdbx' }, touchId: false, name: 'D', tree: null, keep: true })) as EngineResult
    expect(reply).toMatchObject({ ok: true, value: { root: 'r', key: null } })
    const sent = asked[0] as Extract<EngineRequest, { action: 'open' }>
    expect(new TextDecoder().decode(sent.keyFile!)).toBe('key file bytes')
    expect(sent).toMatchObject({ password: 'pw', key: null, keep: true })
    expect(kept.map((k) => k.doc)).toEqual(['d'])
    // A key file the user didn't choose is refused before the vault is asked.
    await expect(call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: '', keyFile: { path: '/etc/hosts', db: null }, touchId: false, name: 'D', tree: null, keep: false })).rejects.toThrow()
    // Touch ID off: nothing kept.
    touchOn = false
    await call('vault:keyed', { action: 'open', doc: 'e', data: new ArrayBuffer(1), password: 'pw', keyFile: null, touchId: false, name: 'E', tree: null, keep: true })
    expect(kept.map((k) => k.doc)).toEqual(['d'])
  })

  it('unlocks with the key Touch ID keeps, and keeps it again if the file could not be read', async () => {
    answers.open = () => ({ ok: false, error: 'failed', detail: 'drive away' })
    const reply = await call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: null, keyFile: null, touchId: true, name: 'D', tree: null, keep: true })
    expect(reply).toMatchObject({ ok: false, error: 'failed' })
    expect(new TextDecoder().decode((asked[0] as { key: ArrayBuffer }).key)).toBe('touch key')
    expect(kept).toEqual([{ doc: 'd', secret: 'touch key', at: 1000 }])
    // Another master key now: not kept again.
    touch = { secret: Buffer.from('touch key'), at: 1000 }
    answers.open = () => ({ ok: false, error: 'wrong-key' })
    await call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: null, keyFile: null, touchId: true, name: 'D', tree: null, keep: true })
    expect(kept).toHaveLength(1)
    touch = { cancelled: true }
    expect(await call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: null, keyFile: null, touchId: true, name: 'D', tree: null, keep: true })).toEqual({ touch: 'cancelled' })
    touch = { refused: true, left: 2 }
    expect(await call('vault:keyed', { action: 'open', doc: 'd', data: new ArrayBuffer(1), password: null, keyFile: null, touchId: true, name: 'D', tree: null, keep: true })).toEqual({ touch: 'refused', left: 2 })
    expect(await call('vault:keyed', { action: 'masterKey', doc: 'd' })).toMatchObject({ ok: false, error: 'bad-request' })
  })

  it('keeps the master keys of open databases when Touch ID is turned on', async () => {
    answers.masterKey = (r) => ok(new TextEncoder().encode(`key ${(r as { doc: string }).doc}`).buffer)
    await call('vault:keep-keys', [
      { doc: 'a', unlockedAt: 5 },
      { doc: 'b', unlockedAt: 6 }
    ])
    expect(kept).toEqual([
      { doc: 'a', secret: 'key a', at: 5 },
      { doc: 'b', secret: 'key b', at: 6 }
    ])
  })

  it('gives the agent the keys to add at unlock, and says which failed', async () => {
    const settings = { use: true, addAtOpen: true, removeAtClose: true, confirm: false, useLifetime: false, lifetime: 0, location: 'attachment', attachment: 'id', destinations: false }
    const key = (title: string, s: object = settings) => ({ entry: title, title, settings: s, problem: null, file: new ArrayBuffer(4), passphrase: '' })
    answers.sshAutoKeys = () => ok([key('A'), key('B', { ...settings, destinations: true })])
    expect(await call('vault:ssh-add-at-open', 'd')).toEqual({ noAgent: null, failed: [{ title: 'B', error: expect.any(String) }] })
    expect(added).toEqual([{ owner: 'd', again: false }])
    agent = { ok: false, message: 'no agent' }
    expect(await call('vault:ssh-add-at-open', 'd')).toEqual({ noAgent: 'no agent', failed: [] })
    answers.sshKey = () => ok(key('A'))
    await call('vault:ssh-add', 'd', 'A')
    expect(added.at(-1)).toEqual({ owner: 'd', again: true })
    expect(await call('vault:ssh-info', 'd', 'A')).toMatchObject({ fingerprint: 'SHA256:x' })
  })
})

describe('main process: .passkey files (CR-067)', () => {
  const good = join(dir, 'site.passkey')
  writeFileSync(good, '{"relyingParty":"example.com"}')
  const big = join(dir, 'big.passkey')
  writeFileSync(big, 'x'.repeat(64 * 1024 + 1))
  const folder = join(dir, 'folder.passkey')
  mkdirSync(folder)
  const loaded = { token: 't', files: [] }

  it('reads dropped .passkey files for the engine and leaves other files alone', async () => {
    answers.passkeysLoad = () => ok(loaded)
    expect(await call('vault:passkey-load', [good, csvFile, big, join(dir, 'gone.passkey'), 42])).toEqual(loaded)
    const r = asked.find((x) => x.action === 'passkeysLoad') as Extract<EngineRequest, { action: 'passkeysLoad' }>
    expect(r.files.map((f) => [f.name, f.problem])).toEqual([
      ['site.passkey', null],
      ['big.passkey', 'too-big'],
      ['gone.passkey', 'unreadable']
    ])
    expect(new TextDecoder().decode(r.files[0].data!)).toContain('example.com')
    expect(r.files[1].data).toBeNull()
    expect(askedAs.at(-1)).toBe('w1')
  })

  it('refuses a folder, and asks the user when nothing was dropped', async () => {
    answers.passkeysLoad = () => ok(loaded)
    passkeyChoice = []
    expect(await call('vault:passkey-load', null)).toBeNull()
    expect(asked).toEqual([])
    expect(await call('vault:passkey-load', [csvFile])).toBeNull()
    passkeyChoice = [folder]
    await call('vault:passkey-load', null, false)
    expect(passkeyAsked.slice(-2)).toEqual([true, false])
    const r = asked.find((x) => x.action === 'passkeysLoad') as Extract<EngineRequest, { action: 'passkeysLoad' }>
    expect(r.files.map((f) => f.problem)).toEqual(['unreadable'])
  })

  it('writes an exported passkey only the user can read, and tells the window only where', async () => {
    answers.passkeyFile = () => ok({ name: 'example.com-me.passkey', text: '{"privateKey":"passkey-secret"}' })
    exportChoice = null
    expect(await call('vault:passkey-export', 'd', 'e')).toBeNull()
    exportChoice = join(dir, 'out.passkey')
    const done = await call('vault:passkey-export', 'd', 'e')
    expect(done).toEqual({ path: exportChoice })
    expect(readFileSync(exportChoice, 'utf8')).toContain('passkey-secret')
    expect(statSync(exportChoice).mode & 0o777).toBe(0o600)
    answers.passkeyFile = undefined
    expect(await call('vault:passkey-export', 'd', 'e')).toHaveProperty('error')
  })
})
