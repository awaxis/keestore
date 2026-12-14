import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_FAILURES, QuickUnlock, VALID_MS, type Sealer } from '../src/main/quickUnlock'

interface Box {
  secret: string
  dropped: boolean
}
let boxes: Box[]
let answer: 'yes' | 'cancel' | 'no'
let pending: (() => void) | null
let wait: boolean
let time: number
let q: QuickUnlock<Box>
const sealer: Sealer<Box> = {
  seal(secret) {
    const b = { secret: secret.toString(), dropped: false }
    boxes.push(b)
    return b
  },
  async open(b) {
    if (wait) await new Promise<void>((r) => (pending = r))
    if (answer === 'no') throw new Error('refused')
    return answer === 'cancel' ? null : Buffer.from(b.secret)
  },
  drop(b) {
    expect(b.dropped).toBe(false)
    b.dropped = true
  }
}
const keep = (doc = 'a', at?: number): void => q.keep(doc, Buffer.from(`key ${doc}`), at)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  boxes = []
  answer = 'yes'
  pending = null
  wait = false
  time = 1e12
  q = new QuickUnlock(sealer, () => time)
})

describe('unlocking with a fingerprint', () => {
  it('gives back what was kept, once', async () => {
    keep()
    expect(await q.open('a')).toEqual({ secret: Buffer.from('key a'), at: expect.any(Number) })
    expect(boxes[0].dropped).toBe(true)
    expect(await q.open('a')).toEqual({ refused: true, left: 0 })
  })
  it('knows nothing of other databases', async () => {
    keep()
    expect(q.has('b')).toBe(false)
    expect(await q.open('b')).toEqual({ refused: true, left: 0 })
    expect(q.has('a')).toBe(true)
  })
  it('lasts 8 hours from the last unlock', async () => {
    keep()
    time += VALID_MS - 1
    expect(q.has('a')).toBe(true)
    keep()
    time += VALID_MS - 1
    expect(q.has('a')).toBe(true)
    time += 1
    expect(q.has('a')).toBe(false)
    expect(boxes.every((b) => b.dropped)).toBe(true)
  })
  it('counts from the unlock, even if the option is turned on later, and never from the future', () => {
    keep('a', time - VALID_MS)
    expect(q.has('a')).toBe(false)
    keep('a', time + 9e9)
    time += VALID_MS
    expect(q.has('a')).toBe(false)
  })
  it('ends when the clock was set back', () => {
    keep()
    time -= 1
    expect(q.has('a')).toBe(false)
  })
  it('ends by itself when the time is up', () => {
    vi.useFakeTimers()
    try {
      keep()
      time += VALID_MS
      vi.advanceTimersByTime(VALID_MS)
      expect(boxes[0].dropped).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
  it('refuses after 3 failures', async () => {
    keep()
    answer = 'no'
    for (let left = MAX_FAILURES - 1; left >= 0; left--) expect(await q.open('a')).toEqual({ refused: true, left })
    expect(boxes[0].dropped).toBe(true)
    answer = 'yes'
    expect(await q.open('a')).toEqual({ refused: true, left: 0 })
  })
  it('does not count cancellations', async () => {
    keep()
    answer = 'cancel'
    for (let i = 0; i < 5; i++) expect(await q.open('a')).toEqual({ cancelled: true })
    answer = 'yes'
    expect(await q.open('a')).toHaveProperty('secret')
  })
  it('shows one prompt at a time', async () => {
    keep()
    wait = true
    const first = q.open('a')
    expect(await q.open('a')).toEqual({ cancelled: true })
    pending!()
    expect(await first).toHaveProperty('secret')
  })
  for (const [what, drop] of [
    ['the database is closed', () => q.forget('a')],
    ['the option is turned off', () => q.forgetAll()],
    ['it is unlocked otherwise', () => keep()],
    ['the time is up', () => void (time += VALID_MS)]
  ] as [string, () => void][]) {
    it(`gives nothing if ${what} during the prompt`, async () => {
      keep()
      wait = true
      const opening = q.open('a')
      drop()
      pending!()
      expect(await opening).toEqual({ refused: true, left: 0 })
      expect(boxes[0].dropped).toBe(true)
    })
  }
  it('forgets everything', () => {
    keep('a')
    keep('b')
    q.forgetAll()
    expect(boxes.map((b) => b.dropped)).toEqual([true, true])
    q.forgetAll()
    q.forget('a')
  })
})
