import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '../src/shared/api'
import { AUTO_SAVE_DELAY, STRIPE_RETURN, TabTimers, autoSaveDue, stripeFor, type UnsavedState } from '../src/renderer/src/unsaved'

const tab = (s: Partial<UnsavedState> = {}): UnsavedState => ({ view: 'main', dirty: true, diskLacks: false, saveError: null, stripeDismissed: false, ...s })

describe('unsaved changes stripe', () => {
  it('shows after an applied change', () => {
    expect(stripeFor(tab(), 'off')).toEqual({ kind: 'unsaved' })
  })

  it('says what the file lacks after a merge', () => {
    expect(stripeFor(tab({ diskLacks: true }), 'off')).toEqual({ kind: 'disk-lacks' })
  })

  it('is hidden with nothing applied (a draft alone), once saved, or when locked', () => {
    expect(stripeFor(tab({ dirty: false }), 'off')).toBeNull()
    expect(stripeFor(tab({ view: 'unlock' }), 'off')).toBeNull()
    expect(stripeFor(tab({ view: 'unlock', saveError: 'disk full' }), 'off')).toBeNull()
  })

  it('is hidden once dismissed, even for a failure', () => {
    expect(stripeFor(tab({ stripeDismissed: true }), 'off')).toBeNull()
    expect(stripeFor(tab({ stripeDismissed: true, saveError: 'disk full' }), 'change')).toBeNull()
  })

  it('with auto-save, shows only a failed save', () => {
    expect(stripeFor(tab(), 'change')).toBeNull()
    expect(stripeFor(tab({ diskLacks: true }), 'change')).toBeNull()
    expect(stripeFor(tab({ saveError: 'disk full' }), 'change')).toEqual({ kind: 'failed', error: 'disk full' })
  })

  it('a failure wins over the unsaved message without auto-save too', () => {
    expect(stripeFor(tab({ saveError: 'read-only' }), 'off')).toEqual({ kind: 'failed', error: 'read-only' })
  })
})

describe('auto-save', () => {
  const ready = { view: 'main' as const, dirty: true, saveError: null, hasDb: true, filePath: '/a.kdbx', draft: false }

  it('is off by default', () => {
    expect(defaultSettings.autoSave).toBe('off')
    expect(autoSaveDue(ready, 'off')).toBe(false)
  })

  it('saves an unlocked, changed database with a file', () => {
    expect(autoSaveDue(ready, 'change')).toBe(true)
  })

  it('waits for an open draft, and skips what has nothing to save', () => {
    expect(autoSaveDue({ ...ready, draft: true }, 'change')).toBe(false)
    expect(autoSaveDue({ ...ready, dirty: false }, 'change')).toBe(false)
    expect(autoSaveDue({ ...ready, hasDb: false, view: 'unlock' }, 'change')).toBe(false)
    expect(autoSaveDue({ ...ready, filePath: null }, 'change')).toBe(false)
  })

  it('stops after a failure, until a save succeeds', () => {
    expect(autoSaveDue({ ...ready, saveError: 'disk full' }, 'change')).toBe(false)
  })
})

describe('tab timers', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('groups quick changes into one save, after the last one', () => {
    const fire = vi.fn()
    const timers = new TabTimers(AUTO_SAVE_DELAY, fire)
    timers.restart('a')
    vi.advanceTimersByTime(1500)
    timers.restart('a')
    vi.advanceTimersByTime(1500)
    expect(fire).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(fire).toHaveBeenCalledTimes(1)
    expect(fire).toHaveBeenCalledWith('a')
    expect(timers.pending('a')).toBe(false)
  })

  it('keeps each tab apart', () => {
    const fire = vi.fn()
    const timers = new TabTimers(STRIPE_RETURN, fire)
    timers.restart('a')
    vi.advanceTimersByTime(STRIPE_RETURN / 2)
    timers.restart('b')
    timers.cancel('b')
    vi.advanceTimersByTime(STRIPE_RETURN / 2)
    expect(fire.mock.calls).toEqual([['a']])
    vi.advanceTimersByTime(STRIPE_RETURN)
    expect(fire).toHaveBeenCalledTimes(1)
  })

  it('a dismissed stripe comes back after 10 minutes', () => {
    expect(STRIPE_RETURN).toBe(10 * 60 * 1000)
  })
})
