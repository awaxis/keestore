/**
 * The proof-of-work asked before a sign-in code (CR-074). The service gives a challenge and a difficulty; this
 * finds a number such that SHA-256(challenge + "\n" + email + "\n" + number) starts with that many zero bits
 * (20: about a million tries, under a second on a recent computer). It runs in a worker thread: the main process
 * keeps answering.
 */
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { POW_CORE } from '../shared/powCore'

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
${POW_CORE}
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
