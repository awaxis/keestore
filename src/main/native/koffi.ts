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
 * koffi.node of @koromix/koffi-darwin-* 3.3.8. The library can't be in the ASAR, whose integrity
 * is checked, so it is checked here: these hashes are in the ASAR.
 */
export const KOFFI_SHA256: Record<string, string> = {
  x64: 'd93de8dbb1c1312c890bfa47d0b812504147ff611a6ed74b4948b792e1928e7a',
  arm64: 'f06b179cf9b5498881ea5ae129fd70d5d27c5057298d671abf371df73b2f3498'
}

let loaded: Koffi | null = null

export function koffi(): Koffi {
  if (loaded) return loaded
  const arch = process.arch
  const path = app.isPackaged
    ? join(process.resourcesPath, 'native', 'koffi.node')
    : join(__dirname, '../../node_modules', '@koromix', `koffi-darwin-${arch}`, `darwin_${arch}`, 'koffi.node')
  if (createHash('sha256').update(readFileSync(path)).digest('hex') !== KOFFI_SHA256[arch]) throw new Error('ERR_NATIVE_HASH')
  const module = { exports: {} as Koffi }
  process.dlopen(module, path)
  return (loaded = module.exports)
}
