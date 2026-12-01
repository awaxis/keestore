import { app } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type Pointer = unknown
export interface NativeFunction {
  (...args: unknown[]): unknown
  /** On another thread. The last argument is the callback. */
  async(...args: unknown[]): void
}
export interface Library {
  func(name: string, result: string, args: string[]): NativeFunction
  func(prototype: string): NativeFunction
  symbol(name: string, type: string): Pointer
}
/** The part of koffi that is used. Its library is loaded directly, without its JavaScript. */
export interface Koffi {
  version: string
  load(path: string): Library
  decode(pointer: Pointer, type: string): Pointer
}

/**
 * koffi.node of @koromix/koffi-* 3.3.8. The library can't be in the ASAR, whose integrity
 * is checked, so it is checked here: these hashes are in the ASAR.
 */
export const KOFFI_SHA256: Record<string, string> = {
  'darwin-x64': 'd93de8dbb1c1312c890bfa47d0b812504147ff611a6ed74b4948b792e1928e7a',
  'darwin-arm64': 'f06b179cf9b5498881ea5ae129fd70d5d27c5057298d671abf371df73b2f3498',
  'win32-x64': 'b3d02113959ead19111ce8f4042829f7fe8b88f9c829bdb333d93c2c7ef484e4',
  'win32-arm64': 'e6cfa89065f6c51b1cf809be544192e2e586e58e8a087fa6bda62f23de37634d',
  'linux-x64': '0d98867542cde65665e318f93ad46aad144f530f1285c376858d2cce3316bca3',
  'linux-arm64': 'f1606920cfb04f94370cc6b33183191aaaa57f28eeefe154bc65c16e2a6f6240'
}

let loaded: Koffi | null = null

export function koffi(): Koffi {
  if (loaded) return loaded
  const { platform, arch } = process
  const path = app.isPackaged
    ? join(process.resourcesPath, 'native', 'koffi.node')
    : join(__dirname, '../../node_modules', '@koromix', `koffi-${platform}-${arch}`, `${platform}_${arch}`, 'koffi.node')
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== KOFFI_SHA256[`${platform}-${arch}`]) throw new Error('ERR_NATIVE_HASH')
  const module = { exports: {} as Koffi }
  process.dlopen(module, path)
  return (loaded = module.exports)
}
