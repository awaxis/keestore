import { describe, expect, it } from 'vitest'
import { UpdateChecker, type UpdateSettings } from '../src/main/updateCheck'
import {
  CHECK_INTERVAL,
  FIRST_CHECK_DELAY,
  MAX_ANSWER,
  UpdateError,
  isDue,
  isNewer,
  noteBlocks,
  noticeFor,
  parseVersion,
  readRelease,
  type UpdateNotice
} from '../src/shared/updates'

const PAGE = 'https://github.com/awaxis/keestore/releases/tag/v1.12.0'
const answer = (fields: Record<string, unknown> = {}): string => JSON.stringify({ tag_name: 'v1.12.0', body: '## New\n- One', html_url: PAGE, draft: false, prerelease: false, ...fields })
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
const code = (fn: () => unknown): string | undefined => {
  try {
    fn()
  } catch (err) {
    return err instanceof UpdateError ? err.code : 'other'
  }
  return undefined
}

describe('versions', () => {
  it('reads a v prefix and ignores a pre-release tag', () => {
    expect(parseVersion('v1.12.0')).toEqual([1, 12, 0])
    expect(parseVersion('1.12.0')).toEqual([1, 12, 0])
    expect(parseVersion('1.13.0-beta.1')).toEqual([1, 13, 0])
    expect(parseVersion('1.12')).toBeNull()
    expect(parseVersion('latest')).toBeNull()
  })

  it('compares numerically', () => {
    expect(isNewer('v1.12.0', '1.11.0')).toBe(true)
    expect(isNewer('1.10.0', '1.9.9')).toBe(true)
    expect(isNewer('2.0.0', '1.99.99')).toBe(true)
    expect(isNewer('v1.12.0', '1.12.0')).toBe(false)
    expect(isNewer('1.11.5', '1.12.0')).toBe(false)
    expect(isNewer('1.12.0-rc.1', '1.12.0')).toBe(false)
    expect(isNewer('nonsense', '1.0.0')).toBe(false)
  })
})

describe('GitHub answer', () => {
  it('reads the tag, the notes and the page', () => {
    expect(readRelease(answer())).toEqual({ version: '1.12.0', notes: '## New\n- One', page: PAGE })
    expect(readRelease(answer({ body: null })).notes).toBe('')
  })

  it('refuses what it cannot trust', () => {
    expect(code(() => readRelease('{not json'))).toBe('unreadable')
    expect(code(() => readRelease('[]'))).toBe('noVersion')
    expect(code(() => readRelease('null'))).toBe('unreadable')
    expect(code(() => readRelease(Uint8Array.from([0xff, 0xfe, 0x7b])))).toBe('unreadable')
    expect(code(() => readRelease(answer({ tag_name: undefined })))).toBe('noVersion')
    expect(code(() => readRelease(answer({ tag_name: 'nightly' })))).toBe('noVersion')
    expect(code(() => readRelease(answer({ draft: true })))).toBe('noVersion')
    expect(code(() => readRelease(answer({ html_url: 'https://evil.example/releases/' })))).toBe('badPage')
    expect(code(() => readRelease(answer({ html_url: 'https://github.com/someone/keestore/releases/tag/v9.0.0' })))).toBe('badPage')
    expect(code(() => readRelease(answer({ html_url: 'http://github.com/awaxis/keestore/releases/tag/v1' })))).toBe('badPage')
    expect(code(() => readRelease(answer({ html_url: `${PAGE} "x"` })))).toBe('badPage')
    expect(code(() => readRelease(answer({ body: 'x'.repeat(MAX_ANSWER) })))).toBe('tooLarge')
  })
})

describe('timing', () => {
  const day = CHECK_INTERVAL
  it('is due once a day', () => {
    expect(isDue(1_000, 0)).toBe(true)
    expect(isDue(10 * day, 10 * day - 1000)).toBe(false)
    expect(isDue(11 * day, 10 * day)).toBe(true)
  })
  it('is due when the clock was moved back', () => {
    expect(isDue(5 * day, 10 * day)).toBe(true)
  })
})

describe('skipped version', () => {
  const release = { version: '1.12.0', notes: '', page: PAGE }
  it('is not offered again by the automatic check, a newer one is', () => {
    expect(noticeFor({ status: 'available', release }, '1.12.0', false)).toBeNull()
    expect(noticeFor({ status: 'available', release: { ...release, version: '1.13.0' } }, '1.12.0', false)).not.toBeNull()
  })
  it('is shown when the user asks', () => {
    expect(noticeFor({ status: 'available', release }, '1.12.0', true)).not.toBeNull()
  })
})

describe('release notes', () => {
  it('keeps headings, items, bold and code', () => {
    const blocks = noteBlocks('## Changes\n\n- **Bold** and `code`\n1. Second\n\nA paragraph\non two lines.')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'item', 'item', 'paragraph'])
    expect(blocks[1].spans).toEqual([{ text: 'Bold', style: 'bold' }, { text: ' and ' }, { text: 'code', style: 'code' }])
    expect(blocks[3].spans).toEqual([{ text: 'A paragraph on two lines.' }])
  })
  it('keeps links, images and HTML as written text', () => {
    const text = '[site](https://x.example) ![img](https://x.example/a.png) <img src=x onerror=alert(1)>'
    expect(noteBlocks(text)).toEqual([{ type: 'paragraph', spans: [{ text }] }])
  })
})

/** A checker with a fake clock, timers and network. */
function setup(initial: Partial<UpdateSettings> = {}, reply: () => Promise<Uint8Array> = async () => bytes(answer())) {
  const settings: UpdateSettings = { updateCheck: true, updateCheckedAt: 0, updateSkipped: '', ...initial }
  const timers: { fn: () => void; at: number }[] = []
  const notices: UpdateNotice[] = []
  let now = 100 * CHECK_INTERVAL
  let requests = 0
  const checker = new UpdateChecker({
    version: '1.11.0',
    settings: () => settings,
    save: (patch) => Object.assign(settings, patch),
    fetch: () => {
      requests++
      return reply()
    },
    notify: (n) => notices.push(n),
    now: () => now,
    setTimer: (fn, ms) => timers.push({ fn, at: now + ms }),
    clearTimer: () => undefined
  })
  /** Moves the clock, running the timers that fall due. */
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      now = next.at
      next.fn()
      await new Promise((r) => setTimeout(r, 0))
    }
    now = end
  }
  return { checker, settings, notices, advance, requests: () => requests, setNow: (v: number) => {
      // Timers wait a duration, whatever the clock says.
      timers.forEach((t) => (t.at += v - now))
      now = v
    }
  }
}

describe('checker', () => {
  it('makes no request while the setting is off or unanswered', async () => {
    for (const updateCheck of [false, null]) {
      const t = setup({ updateCheck })
      t.checker.start()
      await t.advance(3 * CHECK_INTERVAL)
      expect(t.requests()).toBe(0)
    }
  })

  it('asks the question until it is answered', () => {
    const t = setup({ updateCheck: null })
    expect(t.checker.notice()).toEqual({ kind: 'ask' })
    t.checker.answer(false)
    expect(t.settings.updateCheck).toBe(false)
    expect(t.checker.notice()).toBeNull()
    expect(t.requests()).toBe(0)
  })

  it('checks 30 s after launch, then once a day', async () => {
    const t = setup({ updateCheckedAt: 100 * CHECK_INTERVAL - 1000 })
    t.checker.start()
    await t.advance(FIRST_CHECK_DELAY - 1)
    expect(t.requests()).toBe(0)
    await t.advance(1)
    expect(t.requests()).toBe(1)
    expect(t.checker.notice()).toEqual({ kind: 'available', release: { version: '1.12.0', notes: '## New\n- One', page: PAGE } })
    await t.advance(CHECK_INTERVAL - 2 * 60 * 60 * 1000)
    expect(t.requests()).toBe(1)
    await t.advance(3 * 60 * 60 * 1000)
    expect(t.requests()).toBe(2)
  })

  it('checks again when the clock was moved back', async () => {
    const t = setup()
    t.checker.start()
    await t.advance(FIRST_CHECK_DELAY)
    expect(t.requests()).toBe(1)
    t.setNow(50 * CHECK_INTERVAL)
    await t.advance(60 * 60 * 1000 + FIRST_CHECK_DELAY)
    expect(t.requests()).toBe(2)
  })

  it('hides a skipped version and the dismissed stripe', async () => {
    const t = setup()
    await t.checker.automatic(true)
    t.checker.skip('1.12.0')
    expect(t.checker.notice()).toBeNull()
    const u = setup()
    await u.checker.automatic(true)
    u.checker.dismiss()
    expect(u.checker.notice()).toBeNull()
  })

  it('is silent when the automatic check fails, and says why when asked', async () => {
    const t = setup({}, async () => {
      throw new UpdateError('timeout')
    })
    await expect(t.checker.automatic(true)).resolves.toBeUndefined()
    expect(t.notices).toEqual([])
    expect(t.settings.updateCheckedAt).toBe(0)
    expect(await t.checker.manual()).toEqual({ status: 'failed', error: 'timeout' })
  })

  it('checks on request even when the setting is off, skipped or not', async () => {
    const t = setup({ updateCheck: false, updateSkipped: '1.12.0' })
    expect((await t.checker.manual()).status).toBe('available')
    expect(t.requests()).toBe(1)
  })

  it('says when the version is the latest', async () => {
    const t = setup({}, async () => bytes(answer({ tag_name: 'v1.11.0' })))
    expect(await t.checker.manual()).toEqual({ status: 'latest', version: '1.11.0' })
    expect(t.checker.notice()).toBeNull()
  })
})
