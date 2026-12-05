/** The SSH agents on Windows (CR-043): which ones, and keys given to two at once. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPENSSH_PIPE, pageantPipe, targetsFor, type Target } from '../src/main/ssh/agent'

let current: Target[] = []
vi.mock('../src/main/ssh/agent', async (original) => ({ ...(await original<typeof import('../src/main/ssh/agent')>()), targets: () => current }))
const keeper = await import('../src/main/ssh/keeper')

const HASH = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

describe('the Pageant pipe', () => {
  it("is the user's, and only theirs", () => {
    const names = ['openssh-ssh-agent', `pageant.bob.${HASH}`, `pageant.alice.${HASH}`, 'pageant.alice', `pageant.alice.x${HASH}`, `pageant.alice.bob.${HASH}`]
    expect(pageantPipe(names, 'alice')).toBe(`\\\\.\\pipe\\pageant.alice.${HASH}`)
    expect(pageantPipe(names, 'ALICE')).toBe(`\\\\.\\pipe\\pageant.alice.${HASH}`)
    expect(pageantPipe(names, 'carol')).toBeNull()
    // A user called "alice.bob" is not "alice".
    expect(pageantPipe([`pageant.alice.bob.${HASH}`], 'alice')).toBeNull()
  })
})

describe('the agents chosen', () => {
  const env = { SSH_AUTH_SOCK: '/tmp/agent.sock' }
  const pipes = (): string[] => [`pageant.alice.${HASH}`]
  const user = (): string => 'alice'
  it('is the one of SSH_AUTH_SOCK on macOS and Linux, whatever the Windows setting', () => {
    for (const platform of ['darwin', 'linux']) {
      expect(targetsFor(platform, 'both', env, pipes, user)).toEqual([{ kind: 'socket', path: '/tmp/agent.sock' }])
      expect(targetsFor(platform, 'openssh', { SSH_AUTH_SOCK: 'relative' }, pipes, user)).toEqual([{ kind: 'socket', path: null }])
    }
  })
  it('is the setting on Windows, never SSH_AUTH_SOCK', () => {
    const pageant = { kind: 'pageant', path: `\\\\.\\pipe\\pageant.alice.${HASH}` }
    expect(targetsFor('win32', 'openssh', env, pipes, user)).toEqual([{ kind: 'openssh', path: OPENSSH_PIPE }])
    expect(targetsFor('win32', 'pageant', env, pipes, user)).toEqual([pageant])
    expect(targetsFor('win32', 'both', env, pipes, user)).toEqual([{ kind: 'openssh', path: OPENSSH_PIPE }, pageant])
  })
  it('finds no Pageant when it is not running, or the pipes cannot be listed', () => {
    expect(targetsFor('win32', 'pageant', {}, () => [], user)).toEqual([{ kind: 'pageant', path: null }])
    const broken = (): string[] => {
      throw new Error('EPERM')
    }
    expect(targetsFor('win32', 'pageant', {}, broken, user)).toEqual([{ kind: 'pageant', path: null }])
  })
})

const has = (cmd: string): boolean => {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const openssh = process.platform !== 'win32' && ['ssh-keygen', 'ssh-agent', 'ssh-add'].every(has)

describe.skipIf(!openssh)('two agents at once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ks-win-'))
  const one: Target = { kind: 'openssh', path: join(dir, 'one') }
  const two: Target = { kind: 'pageant', path: join(dir, 'two') }
  const gone: Target = { kind: 'pageant', path: null }
  const agents: ChildProcess[] = []
  const opts = { confirm: false, lifetime: 0, removeAtClose: true, again: false }
  const file = (): Uint8Array => readFileSync(join(dir, 'ed'))
  const listed = (t: Target): string => {
    try {
      return execFileSync('ssh-add', ['-l'], { env: { ...process.env, SSH_AUTH_SOCK: t.path! } }).toString()
    } catch (err) {
      return String((err as { stdout: Buffer }).stdout)
    }
  }
  const sshAdd = (t: Target, ...args: string[]): void => void execFileSync('ssh-add', args, { env: { ...process.env, SSH_AUTH_SOCK: t.path! }, stdio: 'ignore' })

  beforeAll(async () => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'ed comment', '-f', join(dir, 'ed')])
    for (const t of [one, two]) {
      agents.push(spawn('ssh-agent', ['-D', '-a', t.path!], { stdio: 'ignore' }))
      for (let i = 0; i < 100 && !existsSync(t.path!); i++) await new Promise((r) => setTimeout(r, 50))
    }
  })
  afterEach(async () => {
    current = [one, two]
    await keeper.releaseAll()
    sshAdd(one, '-D')
    sshAdd(two, '-D')
  })
  afterAll(() => {
    for (const a of agents) a.kill()
    rmSync(dir, { recursive: true, force: true })
  })

  it('gives a key to both, and takes it back from both', async () => {
    current = [one, two]
    expect(await keeper.add('d', file(), '', opts)).toBe(true)
    expect(listed(one)).toContain('ed comment')
    expect(listed(two)).toContain('ed comment')
    expect((await keeper.info(file())).state).toBe('ours')
    expect(await keeper.status()).toEqual({ ok: true, keys: 2 })
    await keeper.release('d')
    expect(listed(one)).not.toContain('ed comment')
    expect(listed(two)).not.toContain('ed comment')
  })

  it("leaves another program's copy alone, and gives the key to the agent that lacks it", async () => {
    current = [one, two]
    sshAdd(one, join(dir, 'ed'))
    expect(await keeper.add('d', file(), '', opts)).toBe(true)
    expect(listed(two)).toContain('ed comment')
    await keeper.release('d')
    expect(listed(one)).toContain('ed comment')
    expect(listed(two)).not.toContain('ed comment')
  })

  it('says the key is from elsewhere when both have it', async () => {
    current = [one, two]
    sshAdd(one, join(dir, 'ed'))
    sshAdd(two, join(dir, 'ed'))
    expect(await keeper.add('d', file(), '', opts)).toBe(false)
    expect((await keeper.info(file())).state).toBe('other')
  })

  it('gives the key to the agent it reaches, and says which one it could not reach', async () => {
    current = [one, gone]
    await expect(keeper.add('d', file(), '', opts)).rejects.toThrow('Pageant: Pageant is not running')
    expect(listed(one)).toContain('ed comment')
    expect(await keeper.status()).toMatchObject({ ok: false, message: expect.stringContaining('Pageant is not running') })
    // Still KeeStore's: it leaves at locking.
    await keeper.release('d')
    expect(listed(one)).not.toContain('ed comment')
  })

  it('takes keys back from the agents they were given to, after the setting changed', async () => {
    current = [one]
    await keeper.add('d', file(), '', opts)
    current = [two]
    await keeper.release('d')
    expect(listed(one)).not.toContain('ed comment')
  })

  it('says when one agent alone is not there', async () => {
    current = [{ kind: 'openssh', path: join(dir, 'nobody') }]
    expect(await keeper.status()).toEqual({ ok: false, message: 'The OpenSSH Authentication Agent service is not running. Start it in Services, or choose Pageant.' })
  })

  it('does not add a key without the limits an agent refuses', async () => {
    // An agent that holds no key and refuses every addition with limits, as Pageant may.
    const path = join(dir, 'strict')
    const server: Server = createServer((s) => {
      s.on('error', () => undefined)
      s.on('data', (d: Buffer) => s.write(d[4] === 11 ? Buffer.from([0, 0, 0, 5, 12, 0, 0, 0, 0]) : Buffer.from([0, 0, 0, 1, 5])))
    }).listen(path)
    current = [{ kind: 'pageant', path }]
    await expect(keeper.add('d', file(), '', { ...opts, lifetime: 60 })).rejects.toThrow('Pageant refused the key with its limits')
    server.close()
  })
})
