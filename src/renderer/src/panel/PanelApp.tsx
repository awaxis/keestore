import { setLanguage, t } from '@shared/i18n'
import type { ContextMenuItem } from '@shared/api'
import { ACTION_KEYS, keyCommand, shortcutLabel, type PanelAction, type PanelChip, type PanelResult, type PanelState, type PanelTotp, type TypedVariant } from '@shared/panel'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Glyph, KpIcon } from '../components/Icons'
import { isRowZone, nextZone, stepInRow, typesCharacter, ZONES, type RowZone, type Zone } from './zones'

const api = window.keestorePanel
const mac = api.platform === 'darwin'

type Message = { text: string; permission?: true } | null

const ACTION_LABELS: Record<PanelAction, 'menu.autoType' | 'panel.user' | 'panel.password' | 'panel.totp' | 'panel.url' | 'panel.open' | 'edit' | 'panel.show'> = {
  autotype: 'menu.autoType',
  user: 'panel.user',
  password: 'panel.password',
  totp: 'panel.totp',
  url: 'panel.url',
  open: 'panel.open',
  edit: 'edit',
  show: 'panel.show'
}

/** The context menu says it in full, as the main window's does. */
const MENU_LABELS: Record<PanelAction, 'menu.autoType' | 'menu.copyUsername' | 'menu.copyPassword' | 'menu.copyTotp' | 'menu.copyUrl' | 'menu.openUrl' | 'edit' | 'panel.show'> = {
  autotype: 'menu.autoType',
  user: 'menu.copyUsername',
  password: 'menu.copyPassword',
  totp: 'menu.copyTotp',
  url: 'menu.copyUrl',
  open: 'menu.openUrl',
  edit: 'edit',
  show: 'panel.show'
}

const COPIES: PanelAction[] = ['user', 'password', 'totp', 'url']

const keyHint = (action: PanelAction): string => shortcutLabel(ACTION_KEYS[action], mac)

/** How far the pointer goes before a press on the chips becomes a drag. */
const DRAG_START = 4

/** A row of chips scrolls sideways with the mouse wheel, and by dragging it. */
function useSideScroll(): { ref: RefObject<HTMLDivElement | null>; dragging: boolean; handlers: HTMLAttributes<HTMLDivElement> } {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; left: number; id: number; moved: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  return {
    ref,
    dragging,
    handlers: {
      onWheel: (e) => {
        const el = ref.current
        // A vertical wheel scrolls the row; a trackpad's sideways swipe already does.
        if (el && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY
      },
      onPointerDown: (e) => {
        if (e.button !== 0 || !ref.current) return
        drag.current = { x: e.clientX, left: ref.current.scrollLeft, id: e.pointerId, moved: false }
      },
      onPointerMove: (e) => {
        const d = drag.current
        const el = ref.current
        if (!d || !el || d.id !== e.pointerId) return
        const dx = e.clientX - d.x
        if (!d.moved && Math.abs(dx) < DRAG_START) return
        if (!d.moved) {
          d.moved = true
          el.setPointerCapture(e.pointerId)
          setDragging(true)
        }
        el.scrollLeft = d.left - dx
      },
      onPointerUp: () => {
        // The click that ends a drag must not pick a chip: dropped in onClickCapture.
        if (!drag.current?.moved) drag.current = null
        setDragging(false)
      },
      onPointerCancel: () => {
        drag.current = null
        setDragging(false)
      },
      onClickCapture: (e) => {
        if (drag.current?.moved) {
          e.stopPropagation()
          e.preventDefault()
        }
        drag.current = null
      }
    }
  }
}

function Chips(props: { zone: 'searches' | 'tags'; chips: PanelChip[]; query: string; onPick: (query: string, index: number) => void; label: string }): ReactNode {
  const { ref, dragging, handlers } = useSideScroll()
  if (!props.chips.length) return null
  return (
    <div ref={ref} className={`panel-chips${dragging ? ' dragging' : ''}`} role="toolbar" aria-label={props.label} data-zone={props.zone} {...handlers}>
      {props.chips.map((c, i) => (
        <button
          key={`${c.kind}:${c.query}`}
          className={`panel-chip ${c.kind}${props.query.trim() === c.query ? ' on' : ''}`}
          tabIndex={-1}
          data-index={i}
          title={c.query}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onPick(c.query, i)}
        >
          {c.kind !== 'condition' && <Glyph name={c.kind === 'tag' ? 'tag' : 'pin'} size={10} />}
          <span>{c.label}</span>
          {c.count !== undefined && <span className="panel-chip-count">{c.count}</span>}
        </button>
      ))}
    </div>
  )
}

function Result(props: { id: string; r: PanelResult; selected: boolean; enterTypes: boolean; now: number | null; onSelect: () => void; onRun: () => void; onMenu: () => void; onCopyTotp: () => void }): ReactNode {
  const { r } = props
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (props.selected) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [props.selected])
  return (
    <div
      ref={ref}
      id={props.id}
      role="option"
      aria-selected={props.selected}
      className={`panel-result${props.selected ? ' selected' : ''}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onSelect}
      onDoubleClick={props.onRun}
      onContextMenu={(e) => {
        e.preventDefault()
        props.onSelect()
        props.onMenu()
      }}
    >
      <span className="panel-result-icon">{r.customIcon ? <img src={r.customIcon} width={20} height={20} alt="" draggable={false} /> : <KpIcon n={r.icon} size={20} />}</span>
      <span className="panel-result-text">
        <span className="panel-result-title">
          {r.title || t('untitled')}
          {r.passkey && (
            <span className="panel-passkey" title={t('passkey.title')}>
              <Glyph name="passkey" size={13} />
            </span>
          )}
        </span>
        <span className="panel-result-sub">
          {r.user && <span>{r.user}</span>}
          <span className="panel-result-group" title={r.group}>
            {r.database ? `${r.database} › ${r.group}` : r.group}
          </span>
        </span>
      </span>
      {props.now !== null && r.actions.includes('totp') && <RowTotp doc={r.doc} id={r.id} now={props.now} onCopy={props.onCopyTotp} />}
      {props.selected && props.enterTypes && r.actions.includes('autotype') && <kbd className="panel-key">{keyHint('autotype')}</kbd>}
    </div>
  )
}

/**
 * A result's one-time code and its countdown, at the right of its row (CR-024). Asked again when
 * it ends; gone when the result leaves the list, the panel hides or the database locks.
 */
function RowTotp(props: { doc: string; id: string; now: number; onCopy: () => void }): ReactNode {
  const { doc, id } = props
  const [totp, setTotp] = useState<PanelTotp | null>(null)
  const [shown, setShown] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async (): Promise<void> => {
      const next = await api.totp(doc, id)
      if (!current) return
      setTotp(next)
      // A little after the end, so the main window computes the next code.
      if (next) timer = setTimeout(() => void ask(), Math.max(0, next.ends - Date.now()) + 50)
    }
    void ask()
    return () => {
      current = false
      clearTimeout(timer)
      setTotp(null)
    }
  }, [doc, id])

  if (!totp) return null
  const left = Math.max(0, Math.ceil((totp.ends - props.now) / 1000))
  // Settings → Hide one-time codes (CR-060): a click shows it for its period; copying works either way.
  const visible = !totp.hidden || shown === totp.code
  const shownCode = visible ? totp.code : '•'.repeat(totp.code.length)
  const half = Math.ceil(totp.code.length / 2)
  return (
    <span className="panel-totp">
      <button
        className={`panel-totp-code${visible ? '' : ' hidden-code'}`}
        tabIndex={-1}
        title={visible ? `${t('totp.copy')} (${keyHint('totp')})` : t('totp.show')}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation()
          if (visible) props.onCopy()
          else setShown(totp.code)
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {totp.steam ? shownCode : `${shownCode.slice(0, half)} ${shownCode.slice(half)}`}
      </button>
      <span className={`panel-totp-left${left <= 5 ? ' ending' : ''}`} title={t('totp.left', { n: left })}>
        {left} s
      </span>
    </span>
  )
}

function ActionBar(props: { result: PanelResult; onRun: (action: PanelAction) => void }): ReactNode {
  return (
    <div className="panel-actions" role="toolbar" aria-label={t('panel.actions')} data-zone="actions">
      {props.result.actions.map((a, i) => (
        <button key={a} className={`panel-action${a === 'autotype' ? ' primary' : ''}`} tabIndex={-1} data-index={i} title={t(MENU_LABELS[a])} onMouseDown={(e) => e.preventDefault()} onClick={() => props.onRun(a)}>
          {COPIES.includes(a) && <Glyph name="copy" size={11} />}
          <span>{t(ACTION_LABELS[a])}</span>
          <kbd className="panel-key">{keyHint(a)}</kbd>
        </button>
      ))}
    </div>
  )
}

function Locked(props: { state: Extract<PanelState, { status: 'locked' }>; onError: (m: Message) => void }): ReactNode {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [doc, setDoc] = useState(props.state.locked[0]?.doc ?? '')
  const input = useRef<HTMLInputElement>(null)
  const current = props.state.locked.find((l) => l.doc === doc) ?? props.state.locked[0]
  useEffect(() => input.current?.focus(), [doc])
  if (!current) return null

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    props.onError(null)
    const error = await api.unlock(current.doc, password)
    setBusy(false)
    if (error === null) setPassword('')
    else {
      props.onError({ text: error })
      input.current?.select()
    }
  }
  const touch = async (): Promise<void> => {
    setBusy(true)
    props.onError(null)
    const error = await api.touchId(current.doc)
    setBusy(false)
    if (error) props.onError({ text: error })
    input.current?.focus()
  }

  return (
    <form className="panel-locked" onSubmit={submit}>
      <div className="panel-locked-head">
        <Glyph name="lock" size={16} />
        {props.state.locked.length > 1 ? (
          <select value={current.doc} onChange={(e) => setDoc(e.target.value)} aria-label={t('panel.database')}>
            {props.state.locked.map((l) => (
              <option key={l.doc} value={l.doc}>
                {l.name}
              </option>
            ))}
          </select>
        ) : (
          <span title={current.path}>{current.name}</span>
        )}
      </div>
      <div className="input-row">
        <input ref={input} type="password" placeholder={t('key.master')} value={password} disabled={busy} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        {current.touchId && (
          <button type="button" className="icon-button" title={t('touch.unlock')} disabled={busy} onClick={() => void touch()}>
            <Glyph name="fingerprint" size={16} />
          </button>
        )}
        <button type="submit" className="button primary" disabled={busy || !password}>
          {t('unlock.unlock')}
        </button>
      </div>
      <p className="hint">{t('panel.keyFileHint')}</p>
    </form>
  )
}

export function PanelApp(): ReactNode {
  const [state, setState] = useState<PanelState | null>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PanelResult[]>([])
  const [searchError, setSearchError] = useState<string | null>(null)
  /** The results are the entries for the window in front (CR-030). */
  const [forWindow, setForWindow] = useState(false)
  const [selected, setSelected] = useState(0)
  const [message, setMessage] = useState<Message>(null)
  /** False once the panel hides: what it showed, such as a one-time code, is dropped. */
  const [visible, setVisible] = useState(true)
  const [forBrowser, setForBrowser] = useState(false)
  const [, setLang] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const searchId = useRef(0)
  const queryRef = useRef('')
  queryRef.current = query
  /** The current item of each row (CR-037), kept while the panel is shown. */
  const rowIndex = useRef<Record<RowZone, number>>({ searches: 0, tags: 0, actions: 0 })
  /** Where the focus was last, to put it back when what had it goes away. */
  const lastZone = useRef<Zone>('field')
  /** Enter auto-types from the field and the results; on a chip or an action, it runs that. */
  const [enterTypes, setEnterTypes] = useState(true)

  const refreshState = useCallback(async (): Promise<void> => {
    const language = await api.language()
    setLanguage(language, api.systemLocale)
    setLang(language)
    setState(await api.getState())
  }, [])

  const search = useCallback(async (q: string): Promise<void> => {
    const id = ++searchId.current
    const r = await api.search(q)
    if (id !== searchId.current) return
    setResults(r.results)
    setSearchError(r.error)
    setForWindow(r.forWindow)
    setSelected(0)
  }, [])

  // Each time the panel comes up: an empty search (or the last one, kept: Settings), and what is open now.
  useEffect(() => {
    /** Back to an empty search. Done as the panel hides, so it never shows the old one for a moment. */
    const reset = (): void => {
      setQuery('')
      setResults([])
      setSearchError(null)
      setForWindow(false)
      searchId.current++
    }
    const shown = (o?: { keepSearch: boolean; forBrowser?: boolean }): void => {
      setVisible(true)
      setForBrowser(o?.forBrowser === true)
      setMessage(null)
      rowIndex.current = { searches: 0, tags: 0, actions: 0 }
      lastZone.current = 'field'
      const keep = o?.keepSearch === true && queryRef.current !== ''
      if (!keep) reset()
      void refreshState()
      // The kept search runs again: the databases or the window in front may have changed.
      if (keep) void search(queryRef.current)
      requestAnimationFrame(() => {
        input.current?.focus()
        // Selected, so typing starts a new search.
        if (keep) input.current?.select()
      })
    }
    shown()
    const offShown = api.onShown(shown)
    const offHidden = api.onHidden((o) => {
      setVisible(false)
      if (o?.keepSearch !== true) reset()
    })
    const offChanged = api.onChanged(() => {
      void refreshState()
      void search(queryRef.current)
    })
    return () => {
      offShown()
      offHidden()
      offChanged()
    }
  }, [refreshState, search])

  // Once a database is unlocked, typing searches.
  useEffect(() => {
    if (state?.status === 'open') input.current?.focus()
  }, [state?.status])

  useEffect(() => {
    if (state?.status !== 'open') return
    const timer = setTimeout(() => void search(query), 60)
    return () => clearTimeout(timer)
  }, [query, state?.status, search])

  // The window takes the height of what it shows.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const report = (): void => api.resize(el.getBoundingClientRect().height)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const current = results[Math.min(selected, results.length - 1)]
  const currentIndex = current ? results.indexOf(current) : -1
  const currentKey = current ? `${current.doc}:${current.id}` : ''

  // The zones the keyboard goes through with Tab (CR-037): those that show something.
  const shownZones = new Set<Zone>(
    state?.status === 'open'
      ? ZONES.filter(
          (z) =>
            z === 'field' ||
            (z === 'searches' && state.chips.length > 0) ||
            (z === 'tags' && state.tags.length > 0) ||
            (z === 'results' && results.length > 0) ||
            (z === 'actions' && !!current?.actions.length)
        )
      : []
  )
  const rowLength = (z: RowZone): number => {
    if (state?.status !== 'open') return 0
    if (z === 'actions') return current?.actions.length ?? 0
    return (z === 'searches' ? state.chips : state.tags).length
  }

  const zoneOf = (el: Element | null): Zone => {
    const z = el?.closest('[data-zone]')?.getAttribute('data-zone') ?? ''
    return (ZONES as readonly string[]).includes(z) ? (z as Zone) : 'field'
  }

  const focusZone = (z: Zone): void => {
    const el = root.current
    if (!el) return
    if (z === 'field') return void input.current?.focus()
    if (z === 'results') return void el.querySelector<HTMLElement>('[data-zone="results"]')?.focus()
    const items = el.querySelectorAll<HTMLElement>(`[data-zone="${z}"] [data-index]`)
    if (!items.length) return void input.current?.focus()
    const i = Math.min(rowIndex.current[z], items.length - 1)
    rowIndex.current[z] = i
    items[i].focus()
    items[i].scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  // Another entry has other actions: back to the first.
  useEffect(() => {
    rowIndex.current.actions = 0
    if (lastZone.current === 'actions') focusZone('actions')
  }, [currentKey])

  // What had the focus went away (no more results, another entry): the focus goes to what is left.
  useEffect(() => {
    const a = document.activeElement
    if (state?.status !== 'open' || lastZone.current === 'field' || (a && a !== document.body)) return
    focusZone(shownZones.has(lastZone.current) ? lastZone.current : 'field')
  })

  // One clock for every code's countdown, running only while codes can be shown.
  const showCodes = visible && results.some((r) => r.actions.includes('totp'))
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!showCodes) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [showCodes])

  const run = async (action: PanelAction, result = current, sequence: TypedVariant | null = null): Promise<void> => {
    if (!result || !result.actions.includes(action)) return
    setMessage(null)
    if (action === 'autotype') {
      const failed = await api.autoType({ doc: result.doc, id: result.id, sequence })
      if (failed) setMessage({ text: failed.message, permission: failed.permission })
      return
    }
    const error = await api.act(result.doc, result.id, action)
    if (error) setMessage({ text: error })
  }

  const menu = async (r: PanelResult): Promise<void> => {
    const has = (a: PanelAction): boolean => r.actions.includes(a)
    const item = (a: PanelAction): ContextMenuItem => ({ id: a, label: t(MENU_LABELS[a]), accelerator: ACTION_KEYS[a], enabled: has(a) })
    const items: ContextMenuItem[] = [
      item('autotype'),
      { label: t('menu.autoTypeVariant'), enabled: r.variants.length > 0, submenu: r.variants.map((v) => ({ id: `autotype:${v}`, label: v })) },
      { type: 'separator' },
      item('user'),
      item('password'),
      item('totp'),
      item('url'),
      item('open'),
      { type: 'separator' },
      item('edit'),
      item('show')
    ]
    const id = await api.showContextMenu(items)
    if (!id) return
    if (id.startsWith('autotype:')) void run('autotype', r, id.slice('autotype:'.length) as TypedVariant)
    else void run(id as PanelAction, r)
  }

  /** Tab between the zones, ← → in a row, Enter and Space on its item, typing back to the field. */
  const moveByKeyboard = (e: KeyboardEvent): boolean => {
    if (state?.status !== 'open') return false
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey
    const zone = zoneOf(document.activeElement)
    if (e.key === 'Tab' && plain) {
      e.preventDefault()
      focusZone(nextZone(zone, shownZones, e.shiftKey))
      return true
    }
    if (isRowZone(zone) && plain && !e.shiftKey) {
      const to = stepInRow(rowIndex.current[zone], rowLength(zone), e.key)
      if (to !== null) {
        e.preventDefault()
        rowIndex.current[zone] = to
        focusZone(zone)
        return true
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        const i = rowIndex.current[zone]
        if (zone === 'actions') {
          const action = current?.actions[i]
          if (action) void run(action)
        } else {
          const chip = (zone === 'searches' ? state.chips : state.tags)[i]
          if (chip) setQuery(chip.query)
        }
        return true
      }
    }
    if (zone !== 'field' && typesCharacter({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey })) {
      e.preventDefault()
      input.current?.focus()
      setQuery(queryRef.current + e.key)
      return true
    }
    return false
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (moveByKeyboard(e)) return
    const command = keyCommand({ key: e.key, mod: mac ? e.metaKey : e.ctrlKey, shift: e.shiftKey, alt: e.altKey })
    if (!command) return
    if (command === 'close') {
      e.preventDefault()
      api.hide()
      return
    }
    // In the unlock form, Enter unlocks.
    if (state?.status !== 'open') return
    e.preventDefault()
    if ('move' in command) setSelected((s) => Math.max(0, Math.min(results.length - 1, s + command.move)))
    else void run(command.action)
  }

  const pick = (zone: 'searches' | 'tags', q: string, index: number): void => {
    rowIndex.current[zone] = index
    setQuery(q)
    input.current?.focus()
  }

  // Brought up by the browser extension to unlock a database: the field says so rather than "Search".
  const browserUnlock = forBrowser && state?.status === 'locked'
  // Unlocked for the browser: that was all it needed, the user goes back to the page. Only once seen locked: just
  // shown, the panel may still hold the state it had before.
  const status = state?.status
  const seenLocked = useRef(false)
  useEffect(() => {
    if (!forBrowser) seenLocked.current = false
    else if (status === 'locked') seenLocked.current = true
    else if (status === 'open' && seenLocked.current) {
      seenLocked.current = false
      setForBrowser(false)
      api.hide()
    }
  }, [forBrowser, status])

  return (
    <div className="panel" ref={root} onKeyDown={onKeyDown} onFocus={(e) => {
        lastZone.current = zoneOf(e.target)
        setEnterTypes(lastZone.current === 'field' || lastZone.current === 'results')
      }}>
      <div className="panel-search" data-zone="field">
        <Glyph name={browserUnlock ? 'globe' : 'search'} size={20} />
        <input
          ref={input}
          value={query}
          placeholder={browserUnlock ? t('panel.browserUnlock') : t('panel.placeholder')}
          disabled={state?.status !== 'open'}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          aria-label={browserUnlock ? t('panel.browserUnlock') : t('panel.placeholder')}
        />
      </div>
      {state?.status === 'open' && (
        <>
          <Chips zone="searches" chips={state.chips} query={query} onPick={(q, i) => pick('searches', q, i)} label={t('sidebar.searches')} />
          <Chips zone="tags" chips={state.tags} query={query} onPick={(q, i) => pick('tags', q, i)} label={t('tags')} />
          {searchError && <div className="panel-note error">{searchError}</div>}
          {!!query.trim() && !searchError && results.length === 0 && <div className="panel-note">{t('panel.noResults')}</div>}
          {forWindow && results.length > 0 && <div className="panel-caption">{t('panel.forWindow')}</div>}
          {results.length > 0 && (
            <div
              className="panel-results"
              role="listbox"
              tabIndex={-1}
              data-zone="results"
              aria-activedescendant={currentIndex >= 0 ? `panel-result-${currentIndex}` : undefined}
              aria-label={forWindow ? t('panel.forWindow') : t('panel.results')}
            >
              {results.map((r, i) => (
                <Result
                  key={`${r.doc}:${r.id}`}
                  id={`panel-result-${i}`}
                  r={r}
                  selected={r === current}
                  enterTypes={enterTypes}
                  now={showCodes ? now : null}
                  onSelect={() => setSelected(i)}
                  onRun={() => void run('autotype', r)}
                  onMenu={() => void menu(r)}
                  onCopyTotp={() => void run('totp', r)}
                />
              ))}
            </div>
          )}
          {current && <ActionBar result={current} onRun={(a) => void run(a)} />}
        </>
      )}
      {state?.status === 'locked' && <Locked state={state} onError={setMessage} />}
      {state?.status === 'none' && (
        <div className="panel-none">
          <span>{t('panel.none')}</span>
          <span className="spacer" />
          {state.last && (
            <button className="button primary" onClick={() => void api.openLast(state.last!.path)}>
              {t('panel.openLast', { name: state.last.name })}
            </button>
          )}
          <button className="button" onClick={() => api.showMain()}>
            {t('panel.showKeeStore')}
          </button>
        </div>
      )}
      {message && message.text && (
        <div className="panel-note error" role="alert">
          <span>{message.text}</span>
          {message.permission && (
            <button className="link-button" onClick={() => api.autoTypePermission()}>
              {t('autotype.openSettings')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
