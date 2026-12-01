import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))

// A packaged app refuses to load a library whose hash is not the expected one.
for (const arch of ['x64', 'arm64']) {
  const path = `node_modules/@koromix/koffi-darwin-${arch}/darwin_${arch}/koffi.node`
  it.skipIf(!existsSync(path))(`knows the hash of koffi for ${arch}`, async () => {
    const { KOFFI_SHA256 } = await import('../src/main/native/koffi')
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(KOFFI_SHA256[arch])
  })
}
