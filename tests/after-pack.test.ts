import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import hashes from '../src/main/native/koffi-sha256.json'

const afterPack: (context: unknown) => Promise<void> = createRequire(import.meta.url)('../scripts/after-pack.cjs').default
const known: Record<string, string> = createRequire(import.meta.url)('../src/main/native/koffi-sha256.json')
const before = { ...hashes }
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'keestore-pack-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true })
  Object.assign(known, before)
})

const run = (electronPlatformName: string, arch: number): Promise<void> =>
  afterPack({ appOutDir: dir, electronPlatformName, arch, packager: { appInfo: { productFilename: 'KeeStore' } } })

for (const [platform, arch, name] of [['darwin', 1, 'x64'], ['darwin', 3, 'arm64'], ['win32', 1, 'x64'], ['linux', 3, 'arm64']] as const) {
  it(`packages ${platform}-${name} only with its koffi library`, async () => {
    await expect(run(platform, arch)).rejects.toThrow(`No koffi library for ${platform}-${name}`)
    const path = join(dir, platform === 'darwin' ? 'KeeStore.app/Contents/Resources' : 'resources', 'native/koffi.node')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, 'library')
    await expect(run(platform, arch)).rejects.toThrow('not the expected one')
    known[`${platform}-${name}`] = createHash('sha256').update('library').digest('hex')
    await run(platform, arch)
  })
}

it('refuses an architecture without a known library', async () => {
  mkdirSync(join(dir, 'resources/native'), { recursive: true })
  writeFileSync(join(dir, 'resources/native/koffi.node'), 'library')
  await expect(run('linux', 2)).rejects.toThrow('not the expected one')
})
