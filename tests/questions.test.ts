import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../src/shared/api'
import { NoticeThrottle, QuestionQueue } from '../src/main/browser/questions'
import type { BrowserQuestion } from '../src/shared/engine'

const access = (site: string): BrowserQuestion => ({ type: 'access', site, entries: [{ id: 'd:e1', title: 'Mail', username: 'me' }] })

describe('browser questions waiting (CR-069)', () => {
  it('shows one question at a time, in order, with how many others wait', async () => {
    let changes = 0
    const q = new QuestionQueue(() => changes++)
    const a = q.ask(access('a.example'))
    const b = q.ask({ type: 'create-group', path: 'X/Y' })
    expect(q.current).toMatchObject({ question: { type: 'access', site: 'a.example' }, more: 1 })
    expect(changes).toBe(2)
    // An answer to a question not shown is ignored.
    expect(q.answer(q.current!.key + 1, true)).toBe(false)
    expect(q.answer(q.current!.key, { allow: ['d:e1'], deny: [], remember: false })).toBe(true)
    expect(await a).toEqual({ allow: ['d:e1'], deny: [], remember: false })
    expect(q.current).toMatchObject({ question: { type: 'create-group' }, more: 0 })
    q.answer(q.current!.key, false)
    expect(await b).toBe(false)
    expect(q.current).toBeNull()
  })

  it('answers the same question asked again (a click each time) with one answer', async () => {
    const q = new QuestionQueue(() => undefined)
    const asked = [q.ask(access('a.example')), q.ask(access('a.example')), q.ask(access('b.example')), q.ask(access('a.example'))]
    expect(q.current!.more).toBe(1)
    expect(q.size).toBe(4)
    q.answer(q.current!.key, null)
    expect(await Promise.all(asked.filter((_, i) => i !== 2))).toEqual([null, null, null])
    expect(q.current).toMatchObject({ question: { site: 'b.example' }, more: 0 })
  })

  it('leaves every question unanswered when cancelled', async () => {
    const q = new QuestionQueue(() => undefined)
    const asked = [q.ask(access('a.example')), q.ask({ type: 'update-login', title: 'T', oldLogin: 'a', login: 'b' })]
    q.cancelAll()
    expect(await Promise.all(asked)).toEqual([null, null])
    expect(q.current).toBeNull()
  })
})

describe('notifications of logins given without asking (CR-069)', () => {
  it('says it at most once per site per minute', () => {
    let now = 0
    const throttle = new NoticeThrottle(60_000, () => now)
    expect(throttle.due('a.example')).toBe(true)
    expect(throttle.due('a.example')).toBe(false)
    expect(throttle.due('b.example')).toBe(true)
    now = 59_999
    expect(throttle.due('a.example')).toBe(false)
    now = 60_000
    expect(throttle.due('a.example')).toBe(true)
  })
})

describe('KeeStore notifications rather than the system’s (CR-069)', () => {
  it('are the default: macOS shows system notifications only for a signed app', () => {
    expect(defaultSettings.systemNotifications).toBe(false)
  })
})
