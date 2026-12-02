import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { bundleOf, handOverLaunches, launchArgs, REPEAT_MS, STARTING_MS, type LaunchEvents, type LaunchHost } from '../src/main/browser/relayLaunch'

const EXEC = '/Applications/KeeStore.app/Contents/MacOS/KeeStore'

function setup(over: Partial<LaunchHost> = {}): { events: EventEmitter; runs: string[][]; handed: number; clock: { t: number }; active: boolean } {
  const events = new EventEmitter()
  const clock = { t: 0 }
  const out = { events, runs: [] as string[][], handed: 0, clock, active: false }
  out.active = handOverLaunches(events as unknown as LaunchEvents, {
    platform: 'darwin',
    packaged: true,
    execPath: EXEC,
    now: () => clock.t,
    run: (command, args) => out.runs.push([command, ...args]),
    handedOver: () => out.handed++,
    ...over
  })
  return out
}

const openFile = (events: EventEmitter, path: unknown): { prevented: boolean } => {
  const e = { prevented: false, preventDefault: () => (e.prevented = true) }
  events.emit('open-file', e, path)
  return e
}

describe('relay hands launches over to KeeStore (BUG-016)', () => {
  it('finds the application folder of a packaged program', () => {
    expect(bundleOf(EXEC)).toBe('/Applications/KeeStore.app')
    expect(bundleOf('/Users/me/Apps/Key Store.app/Contents/MacOS/KeeStore')).toBe('/Users/me/Apps/Key Store.app')
    expect(bundleOf('/opt/KeeStore/keestore')).toBeNull()
    expect(bundleOf('C:\\Program Files\\KeeStore\\KeeStore.exe')).toBeNull()
    expect(bundleOf('KeeStore.app/Contents/MacOS/KeeStore')).toBeNull()
  })

  it('starts a new KeeStore with open -n, with the file if one was asked for', () => {
    expect(launchArgs('/Applications/KeeStore.app')).toEqual(['-n', '/Applications/KeeStore.app'])
    expect(launchArgs('/Applications/KeeStore.app', '/Users/me/A b.kdbx')).toEqual(['-n', '-a', '/Applications/KeeStore.app', '/Users/me/A b.kdbx'])
  })

  it('starts KeeStore when the user opens it, then steps aside', () => {
    const s = setup()
    expect(s.active).toBe(true)
    s.clock.t = STARTING_MS + 500
    s.events.emit('activate')
    expect(s.runs).toEqual([['/usr/bin/open', '-n', '/Applications/KeeStore.app']])
    expect(s.handed).toBe(1)
  })

  it('ignores reopens while the browser is starting it, and a double click', () => {
    const s = setup()
    s.events.emit('activate')
    s.clock.t = STARTING_MS - 1
    s.events.emit('activate')
    expect(s.runs).toEqual([])
    s.clock.t = STARTING_MS
    s.events.emit('activate')
    s.clock.t += REPEAT_MS - 1
    s.events.emit('activate')
    expect(s.runs.length).toBe(1)
    s.clock.t += 1
    s.events.emit('activate')
    expect(s.runs.length).toBe(2)
  })

  it('passes on a file, even at once, and never lets Electron handle it', () => {
    const s = setup()
    const e = openFile(s.events, '/Users/me/Work.kdbx')
    expect(e.prevented).toBe(true)
    expect(s.runs).toEqual([['/usr/bin/open', '-n', '-a', '/Applications/KeeStore.app', '/Users/me/Work.kdbx']])
    expect(openFile(s.events, 'relative.kdbx').prevented).toBe(true)
    expect(openFile(s.events, 42).prevented).toBe(true)
    expect(s.runs.length).toBe(1)
  })

  it('does nothing on other systems, in development, or outside an application folder', () => {
    for (const over of [{ platform: 'win32' }, { platform: 'linux' }, { packaged: false }, { execPath: '/usr/local/bin/electron' }]) {
      const s = setup(over)
      expect(s.active).toBe(false)
      s.clock.t = 10 * STARTING_MS
      s.events.emit('activate')
      expect(s.events.listenerCount('open-file')).toBe(0)
      expect(s.runs).toEqual([])
    }
  })
})
