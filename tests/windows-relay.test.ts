import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RELAY_CMD, relayScript } from '../src/main/browser/windowsRelay'

it('quotes the name of the pipe', () => {
  expect(relayScript("\\\\.\\pipe\\keestore-o'neil’", 10)).toContain("$name = 'keestore-o''neil’’'")
})

const message = (text: string): Buffer => {
  const body = Buffer.from(text)
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length)
  return Buffer.concat([head, body])
}

// The script itself, started through cmd.exe as a browser does, on a pipe of its own.
describe.runIf(process.platform === 'win32')('Windows relay', () => {
  let dir: string
  let pipe: string
  let server: Server
  let client: Socket | null
  let received: Buffer
  let out: Buffer
  let relay: ChildProcess
  let exited: boolean
  let n = 0

  const listen = (): Promise<void> => new Promise((resolve) => server.listen(pipe, resolve))
  const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 50))
    expect(done()).toBe(true)
  }
  const start = (): void => {
    relay = spawn('cmd.exe', ['/d', '/s', '/c', `""${join(dir, 'keestore-host.cmd')}" chrome-extension://test/"`], {
      windowsVerbatimArguments: true,
      windowsHide: true
    })
    relay.stdout!.on('data', (d: Buffer) => (out = Buffer.concat([out, d])))
    relay.on('exit', () => (exited = true))
    relay.stdin!.on('error', () => undefined)
  }

  beforeEach(() => {
    // A space and an accent, as in a user's folder.
    const root = mkdtempSync(join(tmpdir(), 'keestore-relay-'))
    dir = join(root, 'été test')
    pipe = `\\\\.\\pipe\\keestore-test-${process.pid}-${n++}-é'x`
    mkdirSync(dir)
    writeFileSync(join(dir, 'keestore-host.cmd'), RELAY_CMD)
    writeFileSync(join(dir, 'keestore-host.ps1'), relayScript(pipe, 4 * 1024 * 1024))
    received = Buffer.alloc(0)
    out = Buffer.alloc(0)
    client = null
    exited = false
    server = createServer((s) => {
      client = s
      s.on('data', (d: Buffer) => (received = Buffer.concat([received, d])))
      s.on('error', () => undefined)
    })
  })
  afterEach(async () => {
    relay.stdin!.end()
    client?.destroy()
    server.close()
    await until(() => exited)
    rmSync(join(dir, '..'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('relays the first message and large ones exactly, both ways', async () => {
    await listen()
    start()
    const first = message('{"action":"change-public-keys"}')
    const large = message('é\r\n\0'.repeat(100_000))
    relay.stdin!.write(Buffer.concat([first, large, first]))
    await until(() => received.length >= first.length * 2 + large.length)
    expect(received.equals(Buffer.concat([first, large, first]))).toBe(true)
    client!.write(Buffer.concat([large, first]))
    await until(() => out.length >= large.length + first.length)
    expect(out.equals(Buffer.concat([large, first]))).toBe(true)
  }, 30_000)

  it('ends when the browser closes it', async () => {
    await listen()
    start()
    await until(() => client !== null)
    relay.stdin!.end()
    await until(() => exited)
    expect(out.length).toBe(0)
  }, 30_000)

  it('ends when KeeStore quits, without half a message', async () => {
    await listen()
    start()
    await until(() => client !== null)
    client!.end(message('hello').subarray(0, 6))
    await until(() => exited)
    expect(out.length).toBe(0)
  }, 30_000)

  it('refuses a message that is too large', async () => {
    await listen()
    start()
    await until(() => client !== null)
    relay.stdin!.write(Buffer.from([0xff, 0xff, 0xff, 0xff]))
    await until(() => exited)
  }, 30_000)

  it('waits for KeeStore, dropping messages meanwhile', async () => {
    start()
    relay.stdin!.write(message('lost'))
    await new Promise((r) => setTimeout(r, 3000))
    await listen()
    await until(() => client !== null)
    relay.stdin!.write(message('kept'))
    await until(() => received.length > 0)
    expect(received.equals(message('kept'))).toBe(true)
  }, 30_000)
})
