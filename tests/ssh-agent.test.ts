import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { bcryptPbkdf } from '../src/main/ssh/bcrypt'
import { listKeys, targets } from '../src/main/ssh/agent'
import { privateKey, publicInfo } from '../src/main/ssh/key'
import * as keeper from '../src/main/ssh/keeper'
import bcrypt from 'bcrypt-pbkdf'

const has = (cmd: string): boolean => {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
/** Needs OpenSSH, which a build machine may not have. */
const openssh = process.platform !== 'win32' && ['ssh-keygen', 'ssh-agent', 'ssh-add'].every(has)
const mine = process.env.SSH_AUTH_SOCK
const dir = mkdtempSync(join(tmpdir(), 'ks-'))
const file = (name: string): Uint8Array => readFileSync(join(dir, name))
const pub = (name: string): string => readFileSync(join(dir, `${name}.pub`), 'utf8').trim()
const PASS = 'pâss wörd'
const opts = { confirm: false, lifetime: 0, removeAtClose: true, again: false }

const KINDS: [string, string[]][] = [
  ['ed', ['-t', 'ed25519']],
  ['ec256', ['-t', 'ecdsa', '-b', '256']],
  ['ec384', ['-t', 'ecdsa', '-b', '384']],
  ['ec521', ['-t', 'ecdsa', '-b', '521']],
  ['rsa', ['-t', 'rsa', '-b', '2048']],
  ['rsa3', ['-t', 'rsa', '-b', '3072']]
]
/** PEM keys (CR-042): name, ssh-keygen arguments, encrypted. */
const PEM_KINDS: [string, string[], boolean][] = [
  ['pem', ['-t', 'rsa', '-b', '2048', '-m', 'PEM'], false],
  ['pem-enc', ['-t', 'rsa', '-b', '2048', '-m', 'PEM'], true],
  ['p8-rsa', ['-t', 'rsa', '-b', '3072', '-m', 'PKCS8'], false],
  ['p8-rsa-enc', ['-t', 'rsa', '-b', '2048', '-m', 'PKCS8'], true],
  ['sec1', ['-t', 'ecdsa', '-b', '256', '-m', 'PEM'], false],
  ['sec1-384', ['-t', 'ecdsa', '-b', '384', '-m', 'PEM'], false],
  ['sec1-enc', ['-t', 'ecdsa', '-b', '521', '-m', 'PEM'], true],
  ['p8-ec', ['-t', 'ecdsa', '-b', '384', '-m', 'PKCS8'], false],
  ['p8-ec-enc', ['-t', 'ecdsa', '-b', '256', '-m', 'PKCS8'], true]
]
const PEM_ALL: [string, boolean][] = [...PEM_KINDS.map(([n, , e]): [string, boolean] => [n, e]), ['p8-ed', false], ['p8-ed-enc', true]]
const CIPHERS = ['aes128-ctr', 'aes192-ctr', 'aes256-ctr', 'aes128-cbc', 'aes192-cbc', 'aes256-cbc', 'aes128-gcm@openssh.com', 'aes256-gcm@openssh.com']

let agent: ChildProcess | undefined
const sock = join(dir, 'a')
const listed = (): string => {
  try {
    return execFileSync('ssh-add', ['-l'], { env: { ...process.env, SSH_AUTH_SOCK: sock } }).toString()
  } catch (err) {
    return String((err as { stdout: Buffer }).stdout)
  }
}
const sshAdd = (...args: string[]): void => void execFileSync('ssh-add', args, { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: 'ignore' })

beforeAll(async () => {
  if (!openssh) return
  const gen = (name: string, args: string[], pass = ''): void => void execFileSync('ssh-keygen', ['-q', '-f', join(dir, name), '-N', pass, '-C', `${name} comment`, ...args])
  for (const [name, args] of KINDS) gen(name, args)
  for (const c of CIPHERS) gen(`c-${c}`, ['-t', 'ed25519', '-a', '2', '-Z', c], PASS)
  gen('default', ['-t', 'ed25519'], PASS)
  gen('chacha', ['-t', 'ed25519', '-a', '2', '-Z', 'chacha20-poly1305@openssh.com'], PASS)
  gen('slow', ['-t', 'ed25519', '-a', '400'], PASS)
  for (const [name, args, pass] of PEM_KINDS) gen(name, args, pass ? PASS : '')
  // ssh-keygen writes no Ed25519 key in PKCS#8: OpenSSL does.
  const ed = generateKeyPairSync('ed25519')
  writeFileSync(join(dir, 'p8-ed'), ed.privateKey.export({ type: 'pkcs8', format: 'pem' }))
  writeFileSync(join(dir, 'p8-ed-enc'), ed.privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: PASS }))
  const raw = ed.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
  const blob = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), raw])
  for (const n of ['p8-ed', 'p8-ed-enc']) writeFileSync(join(dir, `${n}.pub`), `ssh-ed25519 ${blob.toString('base64')}\n`)
  process.env.SSH_AUTH_SOCK = sock
  agent = spawn('ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' })
  for (let i = 0; i < 100 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50))
  // About twenty ssh-keygen runs (RSA, 400 bcrypt rounds): slow on a loaded build server.
}, 120_000)
afterEach(async () => {
  if (!openssh) return
  await keeper.releaseAll()
  process.env.SSH_AUTH_SOCK = sock
  sshAdd('-D')
})
afterAll(() => {
  agent?.kill()
  process.env.SSH_AUTH_SOCK = mine
  rmSync(dir, { recursive: true, force: true })
})

it('derives keys like the library', async () => {
  const pass = Buffer.from('secret')
  const salt = Buffer.from('0123456789abcdef')
  for (const length of [16, 28, 32, 44, 48]) {
    const want = new Uint8Array(length)
    ;(bcrypt as unknown as { pbkdf(...a: unknown[]): number }).pbkdf(pass, pass.length, salt, salt.length, want, length, 3)
    expect([...(await bcryptPbkdf(pass, salt, length, 3))]).toEqual([...want])
  }
})

describe.skipIf(!openssh)('key files', () => {
  for (const [name] of KINDS) {
    it(`reads ${name}`, () => {
      const i = publicInfo(file(name))
      expect(i.publicKey).toBe(pub(name))
      const line = execFileSync('ssh-keygen', ['-lf', join(dir, name)]).toString()
      expect(line).toContain(i.fingerprint)
      expect(line.startsWith(`${i.bits} `)).toBe(true)
      expect(i).toMatchObject({ encrypted: false, comment: `${name} comment` })
    })
  }
  for (const c of CIPHERS) {
    it(`decrypts ${c}`, async () => {
      expect(publicInfo(file(`c-${c}`))).toMatchObject({ encrypted: true, comment: null })
      expect((await privateKey(file(`c-${c}`), PASS)).comment).toBe(`c-${c} comment`)
      await expect(privateKey(file(`c-${c}`), 'wrong')).rejects.toThrow('not the passphrase')
      await expect(privateKey(file(`c-${c}`), '')).rejects.toThrow('has a passphrase')
    })
  }
  it('decrypts the default settings', async () => expect((await privateKey(file('default'), PASS)).comment).toBe('default comment'))
  it('says what it does not handle', async () => {
    expect(publicInfo(file('chacha')).encrypted).toBe(true)
    await expect(privateKey(file('chacha'), PASS)).rejects.toThrow('chacha20')
    expect(() => publicInfo(file('ed.pub'))).toThrow('format is not supported')
    expect(() => publicInfo(new Uint8Array(70_000))).toThrow('format is not supported')
  })
  it('survives damaged files', async () => {
    for (const name of ['ed', 'rsa', 'ec521', 'c-aes256-ctr', 'c-aes256-gcm@openssh.com']) {
      const lines = Buffer.from(file(name)).toString().trim().split('\n')
      const raw = Buffer.from(lines.slice(1, -1).join(''), 'base64')
      for (let i = 0; i < raw.length; i += 7) {
        for (const bad of [raw.subarray(0, i), Buffer.concat([raw.subarray(0, i), Buffer.from([raw[i] ^ 0xff]), raw.subarray(i + 1)])]) {
          const text = Buffer.from(`${lines[0]}\n${bad.toString('base64')}\n${lines.at(-1)}\n`)
          const err = await privateKey(text, PASS).then(
            () => null,
            (e: Error) => e.message
          )
          if (err !== null) expect(err).toMatch(/format is not supported|passphrase|type|encryption|rounds/)
        }
      }
    }
  })
  it('does not freeze, and stops', async () => {
    let ticks = 0
    let stop = false
    const timer = setInterval(() => (stop = ++ticks >= 3), 5)
    await expect(privateKey(file('slow'), PASS, () => stop)).rejects.toThrow('CANCELLED')
    clearInterval(timer)
    expect(ticks).toBeGreaterThanOrEqual(3)
  })
})

describe.skipIf(!openssh)('PEM key files (CR-042)', () => {
  const head = (name: string): string => pub(name).split(' ').slice(0, 2).join(' ')
  for (const [name, enc] of PEM_ALL) {
    it(`reads ${name}`, async () => {
      const pass = enc ? PASS : ''
      const i = publicInfo(file(name), pass)
      expect(i.publicKey).toBe(head(name))
      const line = execFileSync('ssh-keygen', ['-lf', join(dir, `${name}.pub`)]).toString()
      expect(line).toContain(i.fingerprint)
      expect(line.startsWith(`${i.bits} `)).toBe(true)
      expect(i).toMatchObject({ encrypted: enc, comment: null, oldEncryption: enc && !name.startsWith('p8') })
      expect((await privateKey(file(name), pass)).blob.equals(i.blob)).toBe(true)
      if (!enc) return
      expect(() => publicInfo(file(name))).toThrow('has a passphrase')
      expect(() => publicInfo(file(name), 'wrong')).toThrow('not the passphrase')
      await expect(privateKey(file(name), 'wrong')).rejects.toThrow('not the passphrase')
    })
  }
  it('refuses a DSA key, and survives damaged files', async () => {
    const dsa = generateKeyPairSync('dsa', { modulusLength: 1024, divisorLength: 160 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
    expect(() => publicInfo(Buffer.from(dsa))).toThrow('type DSA')
    for (const name of ['pem', 'sec1', 'p8-ed', 'pem-enc']) {
      const lines = Buffer.from(file(name)).toString().trim().split('\n')
      const body = lines.filter((l) => !l.startsWith('-----') && !l.includes(':') && l.trim())
      const raw = Buffer.from(body.join(''), 'base64')
      const keep = lines.filter((l) => l.startsWith('-----') || l.includes(':') || !l.trim())
      for (let i = 0; i < raw.length; i += 11) {
        const bad = Buffer.concat([raw.subarray(0, i), Buffer.from([raw[i] ^ 0xff]), raw.subarray(i + 1)])
        const text = Buffer.from([...keep.slice(0, -1), bad.toString('base64'), keep.at(-1)].join('\n'))
        const err = await privateKey(text, PASS).then(
          () => null,
          (e: Error) => e.message
        )
        if (err !== null) expect(err).toMatch(/format is not supported|passphrase|type/)
      }
    }
  })
})

describe.skipIf(!openssh)('the agent', () => {
  it('gets PEM keys, which can sign, and leaves the file as it was (CR-042)', async () => {
    for (const [name, enc] of PEM_ALL) {
      const bytes = file(name)
      const before = Buffer.from(bytes)
      expect(await keeper.add('d', bytes, enc ? PASS : '', opts)).toBe(true)
      expect(Buffer.from(bytes).equals(before)).toBe(true)
      execFileSync('ssh-add', ['-T', join(dir, `${name}.pub`)], { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: 'ignore' })
      expect((await keeper.info(bytes, enc ? PASS : '')).state).toBe('ours')
    }
    await keeper.remove(file('pem-enc'), PASS)
    expect((await keeper.info(file('pem-enc'), PASS)).state).toBe('absent')
    await keeper.release('d')
    expect(listed()).toContain('no identities')
  })

  it('is the one of the test', () => expect(targets()).toEqual([{ kind: 'socket', path: sock }]))

  it('gets every kind of key, and can sign with it', async () => {
    for (const [name] of KINDS) {
      expect(await keeper.add('d', file(name), '', opts)).toBe(true)
      expect(listed()).toContain(`${name} comment`)
      execFileSync('ssh-add', ['-T', join(dir, `${name}.pub`)], { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: 'ignore' })
    }
    expect((await keeper.info(file('ed'))).state).toBe('ours')
    expect(await keeper.status()).toEqual({ ok: true, keys: KINDS.length })
    await keeper.release('d')
    expect(listed()).toContain('no identities')
    expect((await keeper.info(file('ed'))).state).toBe('absent')
  })
  it('gets encrypted keys', async () => {
    await keeper.add('d', file('default'), PASS, opts)
    expect(listed()).toContain('default comment')
    await expect(keeper.add('d', file('c-aes256-ctr'), 'x', opts)).rejects.toThrow('not the passphrase')
  })
  it('applies the lifetime and the confirmation', async () => {
    await keeper.add('d', file('ed'), '', { ...opts, lifetime: 3 })
    await keeper.add('d', file('rsa'), '', { ...opts, confirm: true })
    expect(listed()).toContain('ed comment')
    expect(() => execFileSync('ssh-add', ['-T', join(dir, 'rsa.pub')], { env: { ...process.env, SSH_AUTH_SOCK: sock, SSH_ASKPASS: '/usr/bin/false' }, stdio: 'ignore' })).toThrow()
    await new Promise((r) => setTimeout(r, 4500))
    expect(listed()).not.toContain('ed comment')
    expect(listed()).toContain('rsa comment')
    // Gone by itself: adding again works.
    await keeper.add('d', file('ed'), '', opts)
    expect(listed()).toContain('ed comment')
  })
  it('leaves keys of others alone', async () => {
    sshAdd(join(dir, 'ed'))
    expect(await keeper.add('d', file('ed'), '', opts)).toBe(false)
    expect((await keeper.info(file('ed'))).state).toBe('other')
    await keeper.release('d')
    await keeper.releaseAll()
    expect(listed()).toContain('ed comment')
  })
  it('removes a key left by an earlier session when asked', async () => {
    sshAdd(join(dir, 'ed'))
    await keeper.remove(file('ed'))
    expect(listed()).not.toContain('ed comment')
    // Then it can be added, and is KeeStore's.
    await keeper.add('d', file('ed'), '', opts)
    expect((await keeper.info(file('ed'))).state).toBe('ours')
    // Already gone: nothing to do.
    sshAdd('-D')
    await keeper.remove(file('ed'))
  })
  it('keeps a key until its last database closes', async () => {
    await keeper.add('a', file('ed'), '', opts)
    await keeper.add('b', file('ed'), '', opts)
    await keeper.release('a')
    expect(listed()).toContain('ed comment')
    await keeper.release('b')
    expect(listed()).not.toContain('ed comment')
  })
  it('keeps a key not set to be removed, and can remove it by hand', async () => {
    await keeper.add('a', file('ed'), '', { ...opts, removeAtClose: false })
    await keeper.releaseAll()
    expect(listed()).toContain('ed comment')
    await keeper.remove(file('ed'))
    expect(listed()).not.toContain('ed comment')
  })
  it('a database locked during an addition keeps nothing in the agent', async () => {
    const adding = keeper.add('d', file('slow'), PASS, opts)
    await new Promise((r) => setTimeout(r, 60))
    const start = Date.now()
    await keeper.release('d')
    expect(await adding).toBe(true)
    expect(Date.now() - start).toBeLessThan(1500)
    expect(listed()).toContain('no identities')
    const all = keeper.add('d', file('ed'), '', opts)
    await keeper.releaseAll()
    await all
    expect(listed()).toContain('no identities')
    // The same database, unlocked again.
    await keeper.add('d', file('ed'), '', opts)
    expect(listed()).toContain('ed comment')
  })
  it('a key taken out elsewhere is no trouble', async () => {
    await keeper.add('d', file('ed'), '', opts)
    sshAdd('-D')
    expect((await keeper.info(file('ed'))).state).toBe('absent')
    await keeper.release('d')
  })
  it('says when there is no agent, or not a real one', async () => {
    delete process.env.SSH_AUTH_SOCK
    expect(await keeper.status()).toMatchObject({ ok: false, message: 'No SSH agent was found.' })
    process.env.SSH_AUTH_SOCK = 'relative'
    expect(targets()[0].path).toBeNull()
    process.env.SSH_AUTH_SOCK = join(dir, 'nobody')
    await expect(listKeys(targets()[0])).rejects.toThrow('No SSH agent was found')
    expect((await keeper.info(file('ed'))).state).toBe('unknown')
    for (const answer of [[0, 0, 0, 1, 5], [0, 0, 0, 5, 12, 255, 255, 255, 255], [255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 0, 1, 99]]) {
      const path = join(dir, `s${answer.join('')}`.slice(0, 12))
      const server = createServer((s) => s.on('error', () => undefined).end(Buffer.from(answer))).listen(path)
      process.env.SSH_AUTH_SOCK = path
      await expect(listKeys(targets()[0])).rejects.toThrow(/refused|does not answer/)
      server.close()
    }
  })
})
