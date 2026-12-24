/**
 * The proof-of-work asked before a sign-in code (CR-074). The service gives a challenge and a difficulty; this
 * finds a number such that SHA-256(challenge + "\n" + email + "\n" + number) starts with that many zero bits
 * (20: about a million tries, under a second on a recent computer). It runs in a worker thread: the main process
 * keeps answering.
 */
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'

/** Beyond this the service is asking more than a person can wait for: refused rather than run for minutes. */
export const MAX_BITS = 28

export class PuzzleCancelled extends Error {
  constructor() {
    super('cancelled')
  }
}

/** The puzzle couldn't be solved: a difficulty out of range, or the worker gone. Shown as "couldn't check". */
export class PuzzleFailed extends Error {}

export function leadingZeroBits(hash: Uint8Array): number {
  let bits = 0
  for (const byte of hash) {
    if (byte === 0) {
      bits += 8
      continue
    }
    return bits + Math.clz32(byte) - 24
  }
  return bits
}

export const powHash = (challenge: string, email: string, solution: string): Buffer => createHash('sha256').update(`${challenge}\n${email}\n${solution}`).digest()

// Inline, so no separate file has to be bundled. CommonJS: an eval worker is a script. SHA-256 is written out
// here rather than taken from node:crypto: the challenge and the address are hashed once (their full 64-byte blocks),
// then each try hashes only the last block or two, about 4 times faster than a call to crypto per try. The tests
// check its hashes against node:crypto's.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
  0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
  0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
  0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
  0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
  0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])
const W = new Int32Array(64)
function block(h, b, o) {
  for (let i = 0; i < 16; i++) W[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3]
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15]
    const y = W[i - 2]
    W[i] = ((((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 7] + W[i - 16]) | 0
  }
  let a = h[0], c1 = h[1], c2 = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7]
  for (let i = 0; i < 64; i++) {
    const t1 = (k + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0
    const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & c1) ^ (a & c2) ^ (c1 & c2))) | 0
    k = g; g = f; f = e; e = (d + t1) | 0; d = c2; c2 = c1; c1 = a; a = (t1 + t2) | 0
  }
  h[0] = (h[0] + a) | 0; h[1] = (h[1] + c1) | 0; h[2] = (h[2] + c2) | 0; h[3] = (h[3] + d) | 0
  h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0
}
function zeros(h) {
  let b = 0
  for (let i = 0; i < 8; i++) {
    if (h[i] === 0) { b += 32; continue }
    return b + Math.clz32(h[i])
  }
  return b
}
/** SHA-256 of prefix + String(n), the prefix's full blocks hashed once. */
function prepare(prefixText) {
  const prefix = Buffer.from(prefixText, 'utf8')
  const mid = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const full = prefix.length - (prefix.length % 64)
  for (let o = 0; o < full; o += 64) block(mid, prefix, o)
  const rest = prefix.subarray(full)
  const buf = new Uint8Array(192)
  const h = new Int32Array(8)
  return (n) => {
    const digits = String(n)
    buf.fill(0)
    buf.set(rest, 0)
    let len = rest.length
    for (let i = 0; i < digits.length; i++) buf[len++] = digits.charCodeAt(i)
    buf[len] = 0x80
    const blocks = len + 9 <= 64 ? 1 : len + 9 <= 128 ? 2 : 3
    const end = blocks * 64
    const bits = (full + len) * 8
    buf[end - 4] = (bits >>> 24) & 255; buf[end - 3] = (bits >>> 16) & 255; buf[end - 2] = (bits >>> 8) & 255; buf[end - 1] = bits & 255
    h.set(mid)
    for (let b = 0; b < blocks; b++) block(h, buf, b * 64)
    return h
  }
}
const { challenge, email, bits, probe } = workerData
const hash = prepare(challenge + '\\n' + email + '\\n')
if (probe) {
  // For the tests: the hashes of the numbers asked, as hex.
  parentPort.postMessage(probe.map((n) => Array.from(hash(n), (w) => (w >>> 0).toString(16).padStart(8, '0')).join('')))
} else {
  for (let n = 0; n < Number.MAX_SAFE_INTEGER; n++) {
    if (zeros(hash(n)) >= bits) {
      parentPort.postMessage(String(n))
      break
    }
  }
}
`

/** For the tests: the worker's SHA-256 of challenge + "\n" + email + "\n" + n for each n, as hex. */
export function probeHashes(challenge: string, email: string, numbers: number[]): Promise<string[]> {
  const worker = new Worker(WORKER, { eval: true, workerData: { challenge, email, bits: 0, probe: numbers } })
  return new Promise<string[]>((resolve, reject) => {
    worker.once('message', resolve)
    worker.once('error', reject)
  }).finally(() => void worker.terminate())
}

export interface Solving {
  result: Promise<string>
  cancel(): void
}

/** Solves a challenge in a worker thread; cancel() stops it (result rejects with PuzzleCancelled). */
export function solvePuzzle(challenge: string, email: string, bits: number): Solving {
  if (!Number.isInteger(bits) || bits < 1 || bits > MAX_BITS) return { result: Promise.reject(new PuzzleFailed()), cancel: () => {} }
  const worker = new Worker(WORKER, { eval: true, workerData: { challenge, email, bits } })
  let cancelled = false
  const result = new Promise<string>((resolve, reject) => {
    worker.once('message', (n: string) => resolve(n))
    worker.once('error', reject)
    worker.once('exit', () => reject(cancelled ? new PuzzleCancelled() : new PuzzleFailed()))
  }).finally(() => void worker.terminate())
  return {
    result,
    cancel: () => {
      cancelled = true
      void worker.terminate()
    }
  }
}
