import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_DOCUMENT, sanitizeDocumentState, unlockedDocs, type DocumentState, type EngineResult, type Settings, type VaultCopyResult } from '../src/shared/api'
import type { BrowserQuestion, BrowserStep, EngineRequest } from '../src/shared/engine'

type Handler = (e: unknown, ...args: unknown[]) => unknown
const handlers = new Map<string, Handler>()
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn), on: (channel: string, fn: Handler) => handlers.set(channel, fn) },
  BrowserWindow: class {},
  globalShortcut: {},
  screen: {}
}))

const { BrowserRelay, ACCEPTED_FOR_MS, MAX_GENERATED, GENERATED_FOR_MS, generatedId, sanitizeBrowserReply } = await import('../src/main/browser/relay')
const { SearchPanel } = await import('../src/main/panel')

const ok = (value: unknown): EngineResult => ({ ok: true, value })
const effects = (o: Partial<Extract<BrowserStep, { reply: unknown }>['effects']> = {}): Extract<BrowserStep, { reply: unknown }>['effects'] => ({
  changed: [],
  decided: null,
  saved: null,
  generated: null,
  lock: null,
  allowed: null,
  used: [],
  ...o
})

const state = (o: Partial<DocumentState> = {}): DocumentState =>
  sanitizeDocumentState({
    ...NO_DOCUMENT,
    open: true,
    tabs: [
      { id: 'd1', name: 'Work.kdbx', path: '/w/Work.kdbx', locked: false, readOnly: false },
      { id: 'd2', name: 'Home.kdbx', path: '/h/Home.kdbx', locked: true, readOnly: false },
      { id: 'd3', name: 'Shared.kdbx', path: '/s/Shared.kdbx', locked: false, readOnly: true }
    ],
    active: 'd3',
    ...o
  })

describe('what the main window holds (CR-057 part 4)', () => {
  it('lists the unlocked databases, the one shown first', () => {
    expect(unlockedDocs(state())).toEqual([
      { doc: 'd3', name: 'Shared.kdbx', readOnly: true },
      { doc: 'd1', name: 'Work.kdbx', readOnly: false }
    ])
    expect(unlockedDocs(NO_DOCUMENT)).toEqual([])
  })

  it('keeps only well-formed fields from the window', () => {
    const s = sanitizeDocumentState({
      title: 'KeeStore',
      edited: 'yes',
      open: true,
      browserDoc: 7,
      tabs: [{ id: 'd1', name: 'A', path: 5, locked: false, readOnly: false }, null, { id: 9 }],
      active: 'd1',
      searchOptions: { regex: true, groupOnly: 'no', fields: { title: true, notes: 'x' }, scope: { title: true } },
      hidePredefined: true,
      hiddenSearches: ['is:weak', 5, 'x'.repeat(65)]
    })
    expect(s.edited).toBe(false)
    expect(s.browserDoc).toBeNull()
    expect(s.tabs).toEqual([{ id: 'd1', name: 'A', path: null, locked: false, readOnly: false }])
    expect(s.searchOptions).toEqual({ regex: true, scope: { title: true } })
    expect(s.hidePredefined).toBe(true)
    expect(s.hiddenSearches).toEqual(['is:weak'])
    expect(sanitizeDocumentState(null)).toEqual(NO_DOCUMENT)
  })
})

describe('the browser relay in the main process (CR-057 part 4)', () => {
  let asked: EngineRequest[]
  let steps: BrowserStep[]
  let questions: { id: number; question: BrowserQuestion }[]
  let answers: unknown[]
  let remembered: Record<string, boolean>[]
  let changed: string[][]
  let saved: string[][]
  let locked: string[]
  let docs: { doc: string; name: string; readOnly: boolean }[]
  let now: number
  let relay: InstanceType<typeof BrowserRelay>
  let autoAllow = false
  let allowedSites: { site: string; logins: number }[] = []
  let usedIds: string[] = []

  let late = 0
  beforeEach(() => {
    asked = []
    steps = []
    questions = []
    answers = []
    remembered = []
    changed = []
    saved = []
    locked = []
    autoAllow = false
    late = 0
    allowedSites = []
    usedIds = []
    docs = [{ doc: 'd1', name: 'Work.kdbx', readOnly: false }]
    now = 1_000_000
    relay = new BrowserRelay(
      {
        docs: () => docs,
        decisions: () => ({ old: true }),
        expired: () => false,
        autoAllow: () => autoAllow,
        allowed: (site, logins) => void allowedSites.push({ site, logins }),
        used: (ids) => void usedIds.push(...ids),
        vault: async (r) => {
          asked.push(r)
          const step = steps.shift()
          return step ? ok(step) : { ok: false, error: 'failed' }
        },
        ask: async (id, question) => {
          questions.push({ id, question })
          return answers.shift() ?? null
        },
        remember: async (d) => void remembered.push(d),
        changed: (d) => void changed.push(d),
        saved: (ids) => void saved.push(ids),
        late: () => void late++,
        lock: (doc) => void locked.push(doc)
      },
      () => now
    )
  })

  const request = { id: 1, action: 'get-logins', message: { url: 'https://example.com' } } as never

  describe('with an extension that may stop waiting (CR-087)', () => {
    const associate = { id: 2, action: 'associate', message: {} } as never
    const ask: BrowserStep = { ask: { type: 'associate', database: 'Work', taken: [] }, token: 't' } as never
    const done: BrowserStep = { reply: { params: { id: 'Laptop' } }, effects: effects() }
    const client = (gone: boolean, id = 'keepass-helper-a'): { id: string; gone(): boolean } => ({ id, gone: () => gone })
    const given = (): unknown[] => asked.filter((a) => a.action === 'browserAnswer').map((a) => (a as { answer: unknown }).answer)
    const connect = (c: { id: string; gone(): boolean }): Promise<unknown> => {
      steps = [ask, done]
      return relay.handle(associate, c)
    }

    it('connects in time as the others do, with a name proposed', async () => {
      answers = ['Laptop']
      await connect(client(false))
      expect(given()).toEqual(['Laptop'])
      expect(questions[0].question).toMatchObject({ suggested: 'KeePassHelper' })
      expect(late).toBe(0)
    })
    it('makes no connection too late, but does when the same extension asks again, once', async () => {
      answers = ['Laptop']
      await connect(client(true))
      expect(given()).toEqual([null])
      expect(late).toBe(1)
      await connect(client(false, 'keepass-helper-b'))
      expect(given()).toEqual([null, null])
      await connect(client(false))
      expect(given()).toEqual([null, null, 'Laptop'])
      expect(questions).toHaveLength(2)
      await connect(client(false))
      expect(questions).toHaveLength(3)
    })
    it('forgets it after two minutes, for another database, and when refused', async () => {
      answers = ['Laptop']
      await connect(client(true))
      now += ACCEPTED_FOR_MS
      await connect(client(false))
      expect(questions).toHaveLength(2)
      answers = ['Laptop']
      await connect(client(true))
      docs = [{ doc: 'd2', name: 'Home.kdbx', readOnly: false }]
      await connect(client(false))
      expect(questions).toHaveLength(4)
      await connect(client(true))
      expect(late).toBe(2)
      expect(given().at(-1)).toBe(null)
    })
  })

  it('says no database is open when none is unlocked, without asking the vault', async () => {
    docs = []
    expect(await relay.handle(request)).toEqual({ error: 1 })
    expect(asked).toEqual([])
  })

  it('asks the vault with the unlocked databases and the remembered answers, and passes its reply on', async () => {
    steps = [{ reply: { params: { entries: [{ login: 'me', password: 'secret' }] } }, effects: effects() }]
    expect(await relay.handle(request)).toEqual({ params: { entries: [{ login: 'me', password: 'secret' }] } })
    expect(asked).toEqual([{ action: 'browser', request, docs, decisions: { old: true }, expired: false, autoAllow: false }])
    expect(questions).toEqual([])
  })

  it('notes the entry the browser was given (CR-096)', async () => {
    steps = [{ reply: { params: {} }, effects: effects({ used: ['e1'] }) }, { reply: { error: 15 }, effects: effects() }]
    await relay.handle(request)
    await relay.handle(request)
    expect(usedIds).toEqual(['e1'])
  })

  it('passes Allow access without asking on, and tells the user of logins given so (CR-069)', async () => {
    autoAllow = true
    steps = [{ reply: { params: {} }, effects: effects({ allowed: { site: 'example.com', logins: 2 } }) }]
    await relay.handle(request)
    expect((asked[0] as { autoAllow: boolean }).autoAllow).toBe(true)
    expect(allowedSites).toEqual([{ site: 'example.com', logins: 2 }])
  })

  it('shows the questions in the window and gives the vault the answers; none when the window is gone', async () => {
    steps = [
      { token: 't1', ask: { type: 'access', site: 'example.com', entries: [] } },
      { token: 't2', ask: { type: 'create-group', path: 'A/B' } },
      { reply: { params: {} }, effects: effects() }
    ]
    answers = [{ allow: ['e1'], deny: [], remember: false }]
    await relay.handle(request)
    expect(questions.map((q) => q.question.type)).toEqual(['access', 'create-group'])
    expect(asked.slice(1)).toEqual([
      { action: 'browserAnswer', token: 't1', answer: { allow: ['e1'], deny: [], remember: false } },
      { action: 'browserAnswer', token: 't2', answer: null }
    ])
  })

  it('remembers access answers, has changed databases saved, and locks after replying', async () => {
    vi.useFakeTimers()
    try {
      steps = [{ reply: { params: {} }, effects: effects({ decided: { e1: true }, changed: ['d1'], lock: 'd1' }) }]
      await relay.handle(request)
      expect(remembered).toEqual([{ e1: true }])
      expect(changed).toEqual([['d1']])
      expect(locked).toEqual([])
      vi.runAllTimers()
      expect(locked).toEqual(['d1'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells the window which generated password a saved login holds, never the password', async () => {
    steps = [
      { token: 't1', ask: { type: 'generate' } },
      { reply: { params: { password: 'Gen-1' } }, effects: effects({ generated: 'Gen-1' }) }
    ]
    answers = ['Gen-1']
    await relay.handle(request)
    const id = generatedId(questions[0].id)
    steps = [{ reply: { params: {} }, effects: effects({ saved: 'Typed by hand' }) }]
    await relay.handle(request)
    expect(saved).toEqual([])
    steps = [{ reply: { params: {} }, effects: effects({ saved: 'Gen-1' }) }]
    await relay.handle(request)
    expect(saved).toEqual([[id]])
    // Once only.
    steps = [{ reply: { params: {} }, effects: effects({ saved: 'Gen-1' }) }]
    await relay.handle(request)
    expect(saved).toEqual([[id]])
  })

  it(`keeps at most ${MAX_GENERATED} generated passwords, for a day, and none once the page is gone`, async () => {
    const generate = async (password: string): Promise<void> => {
      steps = [
        { token: 't', ask: { type: 'generate' } },
        { reply: { params: {} }, effects: effects({ generated: password }) }
      ]
      answers = [password]
      await relay.handle(request)
    }
    const savedWith = async (password: string): Promise<number> => {
      const before = saved.length
      steps = [{ reply: { params: {} }, effects: effects({ saved: password }) }]
      await relay.handle(request)
      return saved.length - before
    }
    for (let i = 0; i <= MAX_GENERATED; i++) await generate(`p${i}`)
    expect(await savedWith('p0')).toBe(0)
    expect(await savedWith('p1')).toBe(1)
    await generate('old')
    now += GENERATED_FOR_MS
    expect(await savedWith('old')).toBe(0)
    await generate('gone')
    relay.forget()
    expect(await savedWith('gone')).toBe(0)
  })

  it('cancels when the vault fails, and keeps only a well-formed reply', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      steps = []
      expect(await relay.handle(request)).toEqual({ error: 6 })
    } finally {
      quiet.mockRestore()
    }
    expect(sanitizeBrowserReply({ params: [] })).toEqual({ error: 5 })
    expect(sanitizeBrowserReply({ error: 1.5 })).toEqual({ error: 5 })
    expect(sanitizeBrowserReply({ error: 15, extra: 1 })).toEqual({ error: 15 })
  })
})

describe('the search panel asks the vault itself (CR-057 part 4)', () => {
  let asked: EngineRequest[]
  let copies: { doc: string; entry: string; field: string }[]
  let copyResult: VaultCopyResult
  let saidCopied: string[]
  let panelUsed: string[]
  let opened: string[]
  let shown: number
  let documents: DocumentState
  let settings: Settings

  const fromPanel = { sender: 'panel' }
  const call = (channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(handlers.get(channel)!(fromPanel, ...args))

  beforeEach(() => {
    handlers.clear()
    asked = []
    copies = []
    copyResult = 'copied'
    saidCopied = []
    panelUsed = []
    opened = []
    shown = 0
    documents = state()
    settings = { recentFiles: ['/r/Recent.kdbx'], matchWindowTitles: true, panelTotp: true, touchId: true } as Settings
    const panel = new SearchPanel({
      isMac: true,
      isDev: false,
      wayland: () => false,
      locale: () => 'en',
      settings: () => settings,
      mainPage: () => null,
      showMain: () => void shown++,
      openRecent: () => undefined,
      documents: () => documents,
      vault: async (r) => {
        asked.push(r)
        switch (r.action) {
          case 'panelChips':
            return ok({ chips: [{ kind: 'pinned', label: 'p', query: 'p' }], tags: [] })
          case 'panelSearch':
            return ok({ results: [], error: null, forWindow: false })
          case 'panelTotp':
            return ok({ code: '123456', ends: Date.now() + 10_000, period: 30, steam: false, secret: 'NO' })
          case 'forClipboard':
            return ok({ text: r.entry === 'web' ? 'https://example.com' : 'ftp://x', secret: false })
          default:
            return { ok: false, error: 'bad-request' }
        }
      },
      copy: async (doc, entry, field) => (copies.push({ doc, entry, field }), copyResult),
      copied: (what) => void saidCopied.push(what),
      used: (entry) => void panelUsed.push(entry),
      touchIdReady: (doc) => doc === 'd2',
      openExternal: (url) => void opened.push(url),
      steps: async () => ({ error: 'x' }),
      type: async () => 'done',
      autoTypePermission: () => undefined,
      windowTitle: () => null
    })
    panel.isPanel = (sender) => sender === ('panel' as never)
    Object.defineProperty(panel, 'visible', { get: () => true })
    panel.hide = () => undefined
    panel.registerIpc()
  })

  it('shows the chips of the unlocked databases, as the sidebar hides them', async () => {
    documents = state({ hidePredefined: true, hiddenSearches: ['is:weak'] })
    expect(await call('panel:state')).toEqual({ status: 'open', chips: [{ kind: 'pinned', label: 'p', query: 'p' }], tags: [] })
    expect(asked).toEqual([{ action: 'panelChips', docs: ['d3', 'd1'], hidePredefined: true, hidden: ['is:weak'] }])
  })

  it('lists the locked databases, with Touch ID where it is ready, or the last one used', async () => {
    documents = state({ tabs: state().tabs.map((t) => ({ ...t, locked: true })) })
    expect(await call('panel:state')).toEqual({
      status: 'locked',
      locked: [
        { doc: 'd1', name: 'Work.kdbx', path: '/w/Work.kdbx', touchId: false },
        { doc: 'd2', name: 'Home.kdbx', path: '/h/Home.kdbx', touchId: true },
        { doc: 'd3', name: 'Shared.kdbx', path: '/s/Shared.kdbx', touchId: false }
      ]
    })
    documents = NO_DOCUMENT
    expect(await call('panel:state')).toEqual({ status: 'none', last: { path: '/r/Recent.kdbx', name: 'Recent.kdbx' } })
  })

  it('searches the unlocked databases with the main window’s options', async () => {
    documents = state({ searchOptions: { regex: true } })
    expect(await call('panel:search', 'git')).toEqual({ results: [], error: null, forWindow: false })
    expect(asked).toEqual([
      {
        action: 'panelSearch',
        docs: [
          { doc: 'd3', name: 'Shared.kdbx' },
          { doc: 'd1', name: 'Work.kdbx' }
        ],
        query: 'git',
        options: { regex: true },
        window: null,
        byTitle: true
      }
    ])
    expect(await call('panel:search', 'x'.repeat(1001))).toEqual({ results: [], error: null, forWindow: false })
    expect(asked.length).toBe(1)
  })

  it('copies from the vault through the main process, and the window says so', async () => {
    expect(await call('panel:act', 'd1', 'e1', 'password')).toBeNull()
    expect(await call('panel:act', 'd1', 'e1', 'user')).toBeNull()
    expect(await call('panel:act', 'd1', 'e1', 'totp')).toBeNull()
    expect(copies.map((c) => c.field)).toEqual(['Password', 'UserName', 'totp'])
    expect(saidCopied).toEqual(['password', 'user', 'totp'])
    // Each copy, and the website opened (CR-096).
    expect(new Set(panelUsed).size).toBe(1)
    expect(panelUsed.length).toBeGreaterThanOrEqual(3)
    copyResult = 'gone'
    expect(await call('panel:act', 'd1', 'e1', 'url')).toBe('This entry is no longer there.')
    copyResult = 'empty'
    expect(await call('panel:act', 'd1', 'e1', 'url')).toBeTypeOf('string')
    expect(saidCopied.length).toBe(3)
  })

  it('copies nothing from a locked or unknown database', async () => {
    expect(await call('panel:act', 'd2', 'e1', 'password')).toBeTypeOf('string')
    expect(await call('panel:act', 'dX', 'e1', 'password')).toBeTypeOf('string')
    expect(await call('panel:act', 'd1', 'e1', 'autotype')).toBeTypeOf('string')
    expect(copies).toEqual([])
  })

  it('opens only web addresses', async () => {
    expect(await call('panel:act', 'd1', 'web', 'open')).toBeNull()
    expect(await call('panel:act', 'd1', 'ftp', 'open')).toBeTypeOf('string')
    expect(opened).toEqual(['https://example.com'])
  })

  it('gives the panel only the code, its end and period, its kind and whether to hide it, from unlocked databases', async () => {
    const totp = (await call('panel:totp', 'd1', 'e1')) as Record<string, unknown>
    expect(Object.keys(totp).sort()).toEqual(['code', 'ends', 'hidden', 'period', 'steam'])
    // Settings → Hide one-time codes (CR-060), on by default.
    expect(totp.hidden).toBe(true)
    settings = { ...settings, hideTotp: false }
    expect(((await call('panel:totp', 'd1', 'e1')) as Record<string, unknown>).hidden).toBe(false)
    expect(await call('panel:totp', 'd2', 'e1')).toBeNull()
    settings = { ...settings, panelTotp: false }
    expect(await call('panel:totp', 'd1', 'e1')).toBeNull()
  })

  it('leaves showing and editing to the main window', async () => {
    // No main window to ask.
    expect(await call('panel:act', 'd1', 'e1', 'show')).toBeTypeOf('string')
    expect(shown).toBe(0)
    expect(copies).toEqual([])
  })
})
