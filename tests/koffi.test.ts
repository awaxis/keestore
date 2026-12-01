import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: true } }))
const { koffi, NativeLibraryError, KOFFI_SHA256 } = await import('../src/main/native/koffi')

const dir = mkdtempSync(join(tmpdir(), 'keestore-koffi-'))
const target = `${process.platform}-${process.arch}`
const expected = KOFFI_SHA256[target]
Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true })
const dlopen = vi.spyOn(process, 'dlopen').mockImplementation(() => {
  throw new Error('not a library')
})
afterEach(() => void (KOFFI_SHA256[target] = expected))
afterAll(() => {
  dlopen.mockRestore()
  Reflect.deleteProperty(process, 'resourcesPath')
  rmSync(dir, { recursive: true })
})

it('tells a library that is missing, damaged, or does not load', async () => {
  expect(() => koffi()).toThrow(NativeLibraryError)
  mkdirSync(join(dir, 'native'))
  writeFileSync(join(dir, 'native/koffi.node'), 'x')
  expect(() => koffi()).toThrow(NativeLibraryError)
  expect(dlopen).not.toHaveBeenCalled()
  KOFFI_SHA256[target] = '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881'
  expect(() => koffi()).toThrow(NativeLibraryError)
  expect(dlopen).toHaveBeenCalledOnce()
})
