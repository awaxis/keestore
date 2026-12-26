/**
 * Native messaging host mode. The browser starts KeeStore's executable with the
 * extension's origin as an argument; in that case KeeStore opens no window and only
 * relays whole messages between the browser (stdin/stdout) and the running KeeStore
 * (a local socket). It never decrypts anything: the messages are encrypted end to end
 * between the extension and the KeeStore window process.
 */
import { app } from 'electron'
import { spawn } from 'node:child_process'
import { connect, type Socket } from 'node:net'
import { handOverLaunches } from './relayLaunch'
import { frameReader, socketPath } from './transport'

const EXTENSION_ID_FIREFOX = 'keepassxc-browser@keepassxc.org'
/** KeePassHelper in Chrome and Firefox (CR-087). It starts the relay for each message. */
const KEEPASSHELPER = ['chrome-extension://jgnfghanfbjmimbdmnjfofnbcgpkbegj/', '{69ef9498-0139-43e4-97b8-942982ac9158}']
const oneMessage = (argv: string[]): boolean => argv.some((a) => KEEPASSHELPER.includes(a))

/** Whether this process was started by a browser as a native messaging host. */
export function isNativeMessagingHost(argv: string[]): boolean {
  return argv.some((a) => a === '--native-messaging-host' || a.startsWith('chrome-extension://') || a === EXTENSION_ID_FIREFOX || KEEPASSHELPER.includes(a))
}

function withLength(body: Buffer): Buffer {
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length, 0)
  return Buffer.concat([head, body])
}

export function runNativeMessagingHost(): void {
  // No Dock icon, no window, no menu: this process only relays bytes.
  app.dock?.hide()
  // macOS takes this process for KeeStore: opening KeeStore reaches it. Start KeeStore instead (BUG-016).
  handOverLaunches(app, {
    platform: process.platform,
    packaged: app.isPackaged,
    execPath: process.execPath,
    now: () => Date.now(),
    run: (command, args) => {
      // stdout is the browser's channel: the new process must not write to it.
      const child = spawn(command, args, { detached: true, stdio: 'ignore' })
      child.on('error', () => undefined)
      child.unref()
    },
    handedOver: () => {
      app.hide()
      app.dock?.hide()
    }
  })
  const path = socketPath()
  let socket: Socket | null = null
  let stopped = false
  // What arrives during the first attempt to connect. If it fails, KeeStore isn't running and it is dropped.
  let early: Buffer[] | null = []

  const quit = (): void => {
    stopped = true
    socket?.destroy()
    app.exit(0)
  }

  const open = (): void => {
    if (stopped) return
    const s = connect(path)
    s.on('connect', () => {
      socket = s
      for (const m of early ?? []) s.write(m)
      early = null
    })
    // Only whole messages go to the browser, even if KeeStore quits halfway through one.
    s.on(
      'data',
      frameReader(
        (body) => process.stdout.write(withLength(body)),
        () => s.destroy()
      )
    )
    s.on('error', () => undefined)
    s.on('close', () => {
      // KeeStore quit after we were connected: the extension's session keys died with it.
      // Exit, like keepassxc-proxy, so the browser reports the disconnection and the
      // extension starts a new session (new keys, new association test) on its own.
      if (socket === s) return quit()
      early = null
      // The next message starts another relay: end now, so the extension hears at once that KeeStore isn't running.
      if (oneMessage(process.argv)) return quit()
      // KeeStore isn't running yet: keep trying, so the extension connects once it starts.
      if (!stopped) setTimeout(open, 1000)
    })
  }
  open()

  // While KeeStore isn't running, messages are dropped and the extension reports it as not connected.
  process.stdin.on(
    'data',
    frameReader((body) => {
      if (socket) socket.write(withLength(body))
      else early?.push(withLength(body))
    }, quit)
  )
  process.stdin.on('end', quit)
  process.stdin.on('error', quit)
  process.stdout.on('error', quit)
}
