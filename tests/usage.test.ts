import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UsageHistory } from '../src/main/usage'
import { sanitizeHandoff, sanitizeUsed, USED_MAX, type UsedEntry } from '../src/shared/api'
import { formatAgo, setLanguage } from '../src/shared/i18n'

describe('the entries used last (CR-096)', () => {
  let dir: string
  let file: string
  let on: boolean
  let now: number
  let told: UsedEntry[][]
  const make = (): UsageHistory => new UsageHistory({ file: () => file, on: () => on, changed: (l) => void told.push(l), now: () => now })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'keestore-usage-'))
    file = join(dir, 'new', 'used.json')
    on = true
    now = 1000
    told = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps an ID and a date, last used first, and reads them back', async () => {
    const u = make()
    await u.load()
    await u.note(['AAA='])
    now = 2000
    await u.note(['BBB='])
    now = 3000
    await u.note(['AAA='])
    const want = [{ id: 'AAA=', at: 3000 }, { id: 'BBB=', at: 2000 }]
    expect(u.entries()).toEqual(want)
    expect(told.at(-1)).toEqual(want)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(want)
    const again = make()
    await again.load()
    expect(again.entries()).toEqual(want)
  })

  it('clears, also while a write is under way', async () => {
    const u = make()
    void u.note(['AAA='])
    await u.clear()
    expect(u.entries()).toEqual([])
    expect(told.at(-1)).toEqual([])
    expect(existsSync(file)).toBe(false)
  })

  it('notes nothing once turned off, and removes what an older run left', async () => {
    await make().note(['AAA='])
    on = false
    const u = make()
    await u.load()
    await u.note(['BBB='])
    expect(u.entries()).toEqual([])
    expect(existsSync(file)).toBe(false)
  })

  it('starts empty from a damaged file, and goes on when it cannot write', async () => {
    file = join(dir, 'used.json')
    writeFileSync(file, '{not json')
    const u = make()
    await u.load()
    expect(u.entries()).toEqual([])
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    file = join(dir, 'used.json', 'below-a-file.json')
    await u.note(['AAA='])
    expect(error).toHaveBeenCalled()
    expect(u.entries()).toHaveLength(1)
    error.mockRestore()
  })

  it('keeps well-formed records only, each entry once, and not too many', () => {
    expect(sanitizeUsed('x')).toEqual([])
    expect(sanitizeUsed([null, 1, { id: '../a', at: 1 }, { id: 'A', at: 'x' }, { id: 'A', at: 1, title: 'kept?' }, { id: 'A', at: 5 }])).toEqual([{ id: 'A', at: 5 }])
    const many = sanitizeUsed(Array.from({ length: USED_MAX + 5 }, (_, i) => ({ id: `e${i}`, at: i + 1 })))
    expect([many.length, many[0].id]).toEqual([USED_MAX, `e${USED_MAX + 4}`])
  })

  it('goes with a tab to another window', () => {
    expect(sanitizeHandoff({ doc: 'd1', overview: true })?.overview).toBe(true)
    expect(sanitizeHandoff({ doc: 'd1', overview: 'yes' })?.overview).toBe(false)
  })

  it('says how long ago in short, in days from the calendar, then the date', () => {
    const at = (h: number, d = 15): number => new Date(2026, 5, d, h, 0).getTime()
    setLanguage('en', 'en-GB')
    try {
      expect(formatAgo(at(12), at(12) + 20_000)).toBe('now')
      expect(formatAgo(at(13), at(12))).toBe('now')
      expect(formatAgo(at(12), at(12) + 300_000)).toMatch(/^5 min/)
      expect(formatAgo(at(9), at(12))).toMatch(/^3 h/)
      expect(formatAgo(at(22, 14), at(9))).toBe('yesterday')
      expect(formatAgo(at(22, 12), at(9))).toBe('3 days ago')
      expect(formatAgo(new Date(2026, 3, 1).getTime(), at(9))).toBe('1 Apr 2026')
      setLanguage('fr', 'fr-FR')
      expect(formatAgo(at(22, 14), at(9))).toBe('hier')
    } finally {
      setLanguage('en', 'en')
    }
  })
})
