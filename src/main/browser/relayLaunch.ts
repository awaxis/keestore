/**
 * BUG-016. On macOS the relay started by the browser is KeeStore's own program, so macOS takes it
 * for the KeeStore application: opening KeeStore from the Dock, the Finder, Spotlight or a .kdbx
 * file reaches the relay instead of starting KeeStore. The relay hands those launches over to a new
 * KeeStore process, and goes on relaying.
 */

export interface LaunchHost {
  platform: string
  packaged: boolean
  /** The program's path: …/KeeStore.app/Contents/MacOS/KeeStore when packaged. */
  execPath: string
  now(): number
  /** Starts a program, detached, without touching the relay's input and output. */
  run(command: string, args: string[]): void
  /** The launch was handed over: step aside. */
  handedOver(): void
}

/** What the relay listens to: Electron's `app`. */
export interface LaunchEvents {
  on(event: 'activate', listener: () => void): unknown
  on(event: 'open-file', listener: (e: { preventDefault(): void }, path: string) => void): unknown
}

/**
 * macOS may tell a program it is being opened while it starts: those are the browser starting the
 * relay, not the user opening KeeStore.
 */
export const STARTING_MS = 1000
/** Two reopens this close together are one click. */
export const REPEAT_MS = 1000

/** The application folder of a packaged macOS program, or null. */
export function bundleOf(execPath: string): string | null {
  const m = /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)
  return m ? m[1] : null
}

/** The arguments of `open` that start KeeStore as a new process, with the file asked for if any. */
export function launchArgs(bundle: string, file?: string): string[] {
  return file ? ['-n', '-a', bundle, file] : ['-n', bundle]
}

/** Hands the launches the relay receives over to KeeStore. False where there is nothing to do. */
export function handOverLaunches(events: LaunchEvents, host: LaunchHost): boolean {
  if (host.platform !== 'darwin' || !host.packaged) return false
  const bundle = bundleOf(host.execPath)
  if (!bundle) return false
  const started = host.now()
  let last = -Infinity
  const launch = (file?: string): void => {
    const now = host.now()
    if (!file && (now - started < STARTING_MS || now - last < REPEAT_MS)) return
    last = now
    host.run('/usr/bin/open', launchArgs(bundle, file))
    host.handedOver()
  }
  events.on('activate', () => launch())
  events.on('open-file', (e, path) => {
    e.preventDefault()
    if (typeof path === 'string' && path.startsWith('/')) launch(path)
  })
  return true
}
