import { app } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import hashes from './koffi-sha256.json'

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
  /** With a length: that many values, as an array. */
  decode(pointer: Pointer, type: string, length?: number): Pointer
}

/**
 * koffi.node of @koromix/koffi-* 3.3.8. The library can't be in the ASAR, whose integrity
 * is checked, so it is checked here: these hashes are in the ASAR. Packaging checks them too.
 */
export const KOFFI_SHA256: Record<string, string> = hashes

/** The library is missing, is not the expected one, or can't be loaded. */
export class NativeLibraryError extends Error {}

let loaded: Koffi | null = null

export function koffi(): Koffi {
  if (loaded) return loaded
  const { platform, arch } = process
  const path = app.isPackaged
    ? join(process.resourcesPath, 'native', 'koffi.node')
    : join(__dirname, '../../node_modules', '@koromix', `koffi-${platform}-${arch}`, `${platform}_${arch}`, 'koffi.node')
  const module = { exports: {} as Koffi }
  try {
    if (createHash('sha256').update(readFileSync(path)).digest('hex') !== KOFFI_SHA256[`${platform}-${arch}`]) throw new Error('ERR_NATIVE_HASH')
    process.dlopen(module, path)
  } catch (cause) {
    throw new NativeLibraryError('ERR_NATIVE_LIBRARY', { cause })
  }
  return (loaded = module.exports)
}
