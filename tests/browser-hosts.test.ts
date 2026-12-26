import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESCRIPTION, ownerOf } from '../src/main/browser/ownership'

describe('ownerOf', () => {
  const exists = (p: string): boolean => p !== '/gone'
  it('tells this copy, another copy, a copy that is gone and another app apart', () => {
    expect(ownerOf(null, '/me', exists)).toBeNull()
    expect(ownerOf({ description: 'KeePassXC', path: '/me' }, '/me', exists)).toBe('other')
    expect(ownerOf({ description: DESCRIPTION, path: '/me' }, '/me', exists)).toBe('self')
    expect(ownerOf({ description: DESCRIPTION, path: '/you' }, '/me', exists)).toBe('keestore')
    expect(ownerOf({ description: DESCRIPTION, path: '/gone' }, '/me', exists)).toBe('self')
    expect(ownerOf({ description: DESCRIPTION }, '/me', exists)).toBe('self')
  })
})

// Two copies with their own data folders, in a home folder of their own. The registry of
// Windows is not touched by tests.
const env = vi.hoisted(() => ({ profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => env.profile, isPackaged: false, getAppPath: () => '/app' } }))

describe.skipIf(process.platform === 'win32')('two copies of KeeStore', () => {
  const root = mkdtempSync(join(tmpdir(), 'keestore-hosts-'))
  const home = join(root, 'home')
  const savedHome = process.env.HOME
  const copyA = join(root, 'A')
  const copyB = join(root, 'B')
  const folder = process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Google', 'Chrome') : join(home, '.config', 'google-chrome')
  const manifest = join(folder, 'NativeMessagingHosts', 'org.keepassxc.keepassxc_browser.json')
  const keepassxc = JSON.stringify({ name: 'org.keepassxc.keepassxc_browser', description: 'KeePassXC integration with native messaging support', path: '/keepassxc-proxy' })

  const hosts = async (copy: string, extension: 'keepassxc' | 'helper' = 'keepassxc') => {
    env.profile = copy
    const { browserHosts } = await import('../src/main/browser/install')
    const s = (await browserHosts()).find((h) => h.id === 'chrome')!
    const r = s[extension]
    return { installed: r.installed, otherKeeStore: r.otherKeeStore, otherHost: r.otherHost }
  }
  const set = async (copy: string, on: boolean, extension: 'keepassxc' | 'helper' = 'keepassxc'): Promise<void> => {
    env.profile = copy
    const { setBrowserHost } = await import('../src/main/browser/install')
    await setBrowserHost('chrome', on, extension)
  }
  const program = (): string => JSON.parse(readFileSync(manifest, 'utf8')).path
  const mine = { installed: true, otherKeeStore: false, otherHost: false }
  const theirs = { installed: false, otherKeeStore: true, otherHost: false }

  beforeEach(() => {
    process.env.HOME = home
    rmSync(home, { recursive: true, force: true })
    mkdirSync(folder, { recursive: true })
  })
  afterAll(() => {
    process.env.HOME = savedHome
    rmSync(root, { recursive: true, force: true })
  })

  it('shows the other copy as such, leaves it alone, and switches back', async () => {
    await set(copyA, true)
    expect(await hosts(copyA)).toEqual(mine)
    expect(await hosts(copyB)).toEqual(theirs)
    await set(copyB, false)
    expect(program()).toBe(join(copyA, 'browser-host', 'keestore-host.sh'))

    await set(copyB, true)
    expect(await hosts(copyB)).toEqual(mine)
    expect(await hosts(copyA)).toEqual(theirs)
    await set(copyB, false)
    expect(await hosts(copyA)).toEqual(mine)
    await set(copyA, false)
    expect(existsSync(manifest)).toBe(false)
  })

  it('never takes back another copy at startup', async () => {
    await set(copyA, true)
    await set(copyB, true)
    env.profile = copyA
    const { refreshBrowserHosts } = await import('../src/main/browser/install')
    await refreshBrowserHosts()
    expect(program()).toBe(join(copyB, 'browser-host', 'keestore-host.sh'))
  })

  it('keeps KeePassXC for last', async () => {
    mkdirSync(dirname(manifest), { recursive: true })
    writeFileSync(manifest, keepassxc)
    expect(await hosts(copyA)).toEqual({ installed: false, otherKeeStore: false, otherHost: true })
    await set(copyA, true)
    await set(copyB, true)
    await set(copyB, false)
    expect(readFileSync(manifest, 'utf8')).toBe(keepassxc)
    expect(await hosts(copyA)).toEqual({ installed: false, otherKeeStore: false, otherHost: true })
  })

  it('registers KeePassHelper apart, and puts back what was there (CR-087)', async () => {
    const none = { installed: false, otherKeeStore: false, otherHost: false }
    const helper = join(dirname(manifest), 'org.keepasshelper.extension.json')
    mkdirSync(dirname(manifest), { recursive: true })
    writeFileSync(manifest, keepassxc)
    writeFileSync(helper, JSON.stringify({ name: 'org.keepasshelper.extension', description: 'KeePassHelper integration', path: '/keepassxc-proxy' }))
    const before = readFileSync(helper, 'utf8')
    expect(await hosts(copyA, 'helper')).toEqual({ ...none, otherHost: true })
    await set(copyA, true, 'helper')
    expect(await hosts(copyA, 'helper')).toEqual(mine)
    expect(await hosts(copyB, 'helper')).toEqual(theirs)
    expect(readFileSync(manifest, 'utf8')).toBe(keepassxc)
    const m = JSON.parse(readFileSync(helper, 'utf8'))
    expect(m).toMatchObject({ name: 'org.keepasshelper.extension', path: join(copyA, 'browser-host', 'keepasshelper.sh'), allowed_origins: ['chrome-extension://jgnfghanfbjmimbdmnjfofnbcgpkbegj/'] })
    expect(statSync(m.path).mode & 0o111).toBeTruthy()
    await set(copyA, true)
    await set(copyA, false)
    expect(await hosts(copyA, 'helper')).toEqual(mine)
    await set(copyA, false, 'helper')
    expect(readFileSync(helper, 'utf8')).toBe(before)
  })

  it('takes over a copy whose program is gone', async () => {
    await set(copyA, true)
    rmSync(join(copyA, 'browser-host'), { recursive: true })
    expect(await hosts(copyB)).toEqual(mine)
    await set(copyB, false)
    expect(existsSync(manifest)).toBe(false)
  })
})
