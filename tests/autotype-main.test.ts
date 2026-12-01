import { existsSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AutoType, type Typist } from '../src/main/autotype'
import { sanitizeSteps, type TypeStep } from '../src/shared/autotype'

const library = `${process.cwd()}/node_modules/@koromix/koffi-darwin-${process.arch}/darwin_${process.arch}/koffi.node`
vi.mock('../src/main/native/koffi', () => ({
  koffi: () => {
    const module = { exports: {} }
    process.dlopen(module, library)
    return module.exports
  }
}))

const SELF = 1
const APP = 2
let log: string[]
let time: number
let front: () => number | null
let held: () => boolean
let trusted: boolean
let hidden: boolean
let typist: Typist
let a: AutoType

beforeEach(() => {
  log = []
  time = 0
  hidden = false
  trusted = true
  front = () => (hidden && time >= 100 ? APP : SELF)
  held = () => false
  typist = {
    refusal: () => (trusted ? null : 'untrusted'),
    leave: () => void (hidden = true),
    front: () => (front() === SELF ? null : front()),
    modifiersHeld: () => held(),
    text: (c) => void log.push(c),
    key: (k) => void log.push(`<${k}>`),
    wait: async (ms) => void (time += ms)
  }
  a = new AutoType()
})

const steps: TypeStep[] = [{ text: 'aé😀' }, { key: 'tab' }, { delay: 120 }, { text: 'b' }, { key: 'enter' }]

describe('typing', () => {
  it('types into the application behind, whole characters at a time', async () => {
    expect(await a.run(() => typist, steps)).toBe('done')
    expect(log).toEqual(['a', 'é', '😀', '<tab>', 'b', '<enter>'])
    expect(time).toBeGreaterThanOrEqual(100 + 150 + 120)
  })

  it('does not hide or type without the permission', async () => {
    trusted = false
    expect(await a.run(() => typist, steps)).toBe('untrusted')
    expect([hidden, log]).toEqual([false, []])
  })

  it.each([SELF, null])('types nothing when no application comes to the front (%s)', async (pid) => {
    front = () => pid
    expect(await a.run(() => typist, steps)).toBe('no-app')
    expect(log).toEqual([])
    expect(time).toBeLessThanOrEqual(2000)
  })

  it('waits for the shortcut to be released', async () => {
    held = () => time < 900
    expect(await a.run(() => typist, steps)).toBe('done')
    expect(time).toBeGreaterThan(900)
  })

  it('gives up when a modifier stays down', async () => {
    held = () => true
    expect(await a.run(() => typist, steps)).toBe('modifiers')
    expect(log).toEqual([])
  })

  it.each([[SELF], [3], [null]])('stops when the front changes while typing (%s)', async (pid) => {
    const normal = front
    front = () => (log.length >= 2 ? pid : normal())
    expect(await a.run(() => typist, steps)).toBe('stopped')
    expect(log).toEqual(['a', 'é'])
  })

  it('stops when the front changes before the first character or during a delay', async () => {
    front = () => (!hidden || time < 100 ? SELF : time < 200 ? APP : 3)
    expect(await a.run(() => typist, steps)).toBe('stopped')
    expect(log).toEqual([])
    time = 0
    hidden = false
    log = []
    front = () => (!hidden || time < 100 ? SELF : time < 2000 ? APP : 3)
    expect(await a.run(() => typist, [{ text: 'a' }, { delay: 60_000 }, { text: 'b' }])).toBe('stopped')
    expect(log).toEqual(['a'])
    expect(time).toBeLessThan(2200)
  })

  it('stops at a modifier where it matters, and undoes what it began', async () => {
    const calls: string[] = []
    typist.begin = async () => (calls.push('begin'), null)
    typist.end = async () => void calls.push('end')
    typist.close = () => void calls.push('close')
    held = () => log.length === 1
    expect(await a.run(() => typist, steps)).toBe('done')
    expect(calls).toEqual(['begin', 'end', 'close'])
    log = []
    typist.disturbed = true
    expect(await a.run(() => typist, steps)).toBe('pressed')
    expect(log).toEqual(['a'])
    typist.text = () => {
      throw new Error('x')
    }
    held = () => false
    calls.length = 0
    await expect(a.run(() => typist, steps)).rejects.toThrow('x')
    expect(calls).toEqual(['begin', 'end', 'close'])
  })

  it('types nothing when it is refused', async () => {
    typist.begin = async () => 'blocked'
    expect(await a.run(() => typist, steps)).toBe('blocked')
    expect(log).toEqual([])
    typist.refusal = () => 'wayland'
    hidden = false
    expect(await a.run(() => typist, steps)).toBe('wayland')
    expect(hidden).toBe(false)
  })

  it('runs one at a time, and again after a failure', async () => {
    const first = a.run(() => typist, steps)
    expect(await a.run(() => typist, steps)).toBe('busy')
    expect(await first).toBe('done')
    typist.text = () => {
      throw new Error('ERR_KEY_EVENT')
    }
    await expect(a.run(() => typist, steps)).rejects.toThrow('ERR_KEY_EVENT')
    typist.text = (c) => void log.push(c)
    expect(await a.run(() => typist, steps)).toBe('done')
  })
})

describe('steps from the window', () => {
  it('keeps only what may be typed', () => {
    expect(sanitizeSteps([{ text: 'a', x: 1 }, { key: 'tab' }, { delay: 5 }])).toEqual([{ text: 'a' }, { key: 'tab' }, { delay: 5 }])
    for (const bad of [null, 'a', [], [null], [{}], [{ text: 'a\n' }], [{ text: '\u001b' }], [{ key: 'f1' }], [{ key: 'toString' }], [{ delay: -1 }], [{ delay: 1.5 }], [{ delay: 60_001 }], [{ delay: 40_000 }, { delay: 40_000 }], [{ text: 'a'.repeat(20_001) }], Array(2001).fill({ key: 'tab' })])
      expect(sanitizeSteps(bad)).toBeNull()
  })
})

describe.runIf(existsSync(library))('key events', () => {
  it('hold the characters and no modifier, unsent', async () => {
    const { readBack, frontProcess, modifiersHeld } = await import('../src/main/native/typing')
    for (const c of ['a', 'é', 'ß', '€', '~', '{', '語', '😀', '́']) expect(readBack(c)).toEqual({ text: c, flags: 0 })
    expect(typeof modifiersHeld()).toBe('boolean')
    const pid = frontProcess()
    expect(pid === null || pid > 0).toBe(true)
  })
})
