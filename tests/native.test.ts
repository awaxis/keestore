import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))

// A packaged app refuses to load a library whose hash is not the expected one.
for (const target of ['darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64']) {
  const path = `node_modules/@koromix/koffi-${target}/${target.replace('-', '_')}/koffi.node`
  it.skipIf(!existsSync(path))(`knows the hash of koffi for ${target}`, async () => {
    const { KOFFI_SHA256 } = await import('../src/main/native/koffi')
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(KOFFI_SHA256[target])
  })
}
