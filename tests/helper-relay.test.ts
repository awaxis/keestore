import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linuxRelay, ncRelay } from '../src/main/browser/helperHost'

// The scripts themselves, as a browser starts them.
describe.skipIf(process.platform === 'win32')('the relay of KeePassHelper (CR-087)', () => {
  const relay = async (script: (socket: string, program: string) => string, listening: boolean): Promise<{ out: string; ms: number }> => {
    const dir = mkdtempSync(join(tmpdir(), "ks'r-"))
    const socket = join(dir, 's.sock')
    const program = join(dir, 'program')
    writeFileSync(program, '#!/bin/sh\necho "program $1 $2"\n')
    writeFileSync(join(dir, 'relay.sh'), script(socket, program))
    for (const f of ['program', 'relay.sh']) chmodSync(join(dir, f), 0o755)
    const server = createServer((s) => s.on('data', (d) => s.write(`got ${d}`)))
    if (listening) await new Promise<void>((r) => server.listen(socket, r))
    const from = Date.now()
    const out = await new Promise<string>((resolve) => {
      const p = spawn(join(dir, 'relay.sh'), ['chrome-extension://x/'])
      let text = ''
      p.stdout.on('data', (d) => {
        text += d
        p.kill()
      })
      p.stdin.on('error', () => undefined)
      p.on('close', () => resolve(text))
      p.stdin.write('hello')
    })
    server.close()
    rmSync(dir, { recursive: true, force: true })
    return { out, ms: Date.now() - from }
  }
  it.runIf(process.platform === 'darwin')('passes messages on macOS, and ends when KeeStore is closed', async () => {
    expect((await relay(ncRelay, true)).out).toBe('got hello')
    const closed = await relay(ncRelay, false)
    expect(closed.out).toBe('')
    expect(closed.ms).toBeLessThan(2000)
  })
  it('passes messages with the netcat found, or starts the program', async () => {
    const { out } = await relay(linuxRelay, true)
    const known = ['nc.openbsd', 'ncat', 'nc'].some((n) => /-[0-9A-Za-z]*U/.test(String(spawnSync(n, ['-h']).stderr) + String(spawnSync(n, ['-h']).stdout)))
    expect(out.trim()).toBe(known ? 'got hello' : 'program --native-messaging-host chrome-extension://x/')
  })
})
