import { formatAgo, formatDate, t } from '@shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { EngineRequest, EntryRow } from '@shared/engine'
import { rowColorsOf } from '../kdbx/database'
import { carriesFiles, droppedPasskeys, readDropped } from '../fileDrop'
import { attachFiles, importPasskeys, noteUsed, updateSettings, copyField, entryContextMenu, pruneSelection, select, selectEntry, runCondition, selectionOf, toolbarHasSearch, setFocus, showInGroup, useStore } from '../store'
import { LIST_VIEWS, type ContextMenuItem, type ListView } from '@shared/api'
import { byRectangle, extendBy, extendTo, rowsHit, selectAll, toggle, type Rows, type RowSpan } from '../selection'
import { modKey, startDrag } from './GroupTree'
import { useExpired } from '../useExpired'
import { ClipboardCountdown } from './ClipboardCountdown'
import { Glyph, ItemIcon } from './Icons'
import { CopyActions, useMinute } from './Overview'
import { useCustomIcons, useVault } from '../vaultLink'
import { SearchBox } from './SearchBox'

type ColumnId = 'files' | 'title' | 'username' | 'password' | 'url' | 'group' | 'modified'

interface Column {
  id: ColumnId
  label: 'files' | 'title' | 'username' | 'password' | 'url' | 'group' | 'modified'
  /** Default width in pixels. */
  width: number
  value: (e: EntryRow) => string
  /** Field copied when the cell is double-clicked. */
  copy?: 'UserName' | 'Password' | 'URL'
  /** A narrow column of icons: its width can't be changed, and its header is an icon. */
  icon?: 'files'
}

const columns: Column[] = [
  // A paper clip on entries with attachments (CR-029), to find them at a glance.
  { id: 'files', label: 'files', width: 26, value: (e) => (e.attachments ? String(e.attachments) : ''), icon: 'files' },
  { id: 'title', label: 'title', width: 200, value: (e) => e.title },
  { id: 'username', label: 'username', width: 150, value: (e) => e.userName, copy: 'UserName' },
  { id: 'password', label: 'password', width: 100, value: (e) => (e.hasPassword ? '••••••••' : ''), copy: 'Password' },
  { id: 'url', label: 'url', width: 180, value: (e) => e.url, copy: 'URL' },
  { id: 'group', label: 'group', width: 120, value: (e) => e.groupPath },
  { id: 'modified', label: 'modified', width: 150, value: (e) => (e.modified ? formatDate(new Date(e.modified)) : '') }
]

const MIN_COLUMN_WIDTH = 40
/** A list narrower than this shows each entry on three lines instead of columns (CR-099). */
const COMPACT_BELOW = 500
/** Height of the list's header, which stays at the top while the rows scroll. */
const HEADER_HEIGHT = 24
/** Pixels the pointer moves before a press on empty space draws a rectangle (CR-062). */
const BAND_THRESHOLD = 4
/** Distance from the list's top or bottom edge where a rectangle scrolls the list. */
const SCROLL_EDGE = 24
const NO_SELECTION = { ids: [], lead: null, anchor: null }
const LAYOUT_KEY = 'keestore.columns'

interface ColumnLayout {
  /** Widths in pixels of the columns the user resized; the others use their default. */
  widths: Partial<Record<ColumnId, number>>
  /** Columns the user hid. Title is always shown. */
  hidden: ColumnId[]
  /** Fit the columns to the list's width instead of scrolling sideways. */
  fit: boolean
}

const defaultLayout: ColumnLayout = { widths: {}, hidden: [], fit: false }

function loadLayout(): ColumnLayout {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<ColumnLayout>
    return {
      widths: raw.widths && typeof raw.widths === 'object' ? raw.widths : {},
      hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((id) => id !== 'title') : [],
      fit: raw.fit === true
    }
  } catch {
    return defaultLayout
  }
}

function storeLayout(layout: ColumnLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
  } catch {
    /* layout preference only */
  }
}

function sortValue(e: EntryRow, col: ColumnId): string | number {
  if (col === 'modified') return e.modified
  if (col === 'password') return 0
  if (col === 'files') return e.attachments
  return columns.find((c) => c.id === col)!.value(e).toLowerCase()
}

/** After an entry's title: a passkey, a live share. */
function Marks({ e }: { e: EntryRow }): ReactNode {
  return (
    <>
      {e.hasPasskey && (
        <span className="passkey-mark" title={t('passkey.title')}>
          <Glyph name="passkey" size={13} />
        </span>
      )}
      {e.shared && (
        <span className="passkey-mark share-mark" title={t('share.mark')}>
          <Glyph name="share" size={13} />
        </span>
      )}
    </>
  )
}

function FilesMark({ n }: { n: number }): ReactNode {
  const text = t('count.files', { n })
  return (
    <span className="files-mark" title={text} aria-label={text}>
      <Glyph name="paperclip" size={13} />
    </span>
  )
}

/** Settings → User Interface, and the menu of the list's top line. */
export const VIEW_TEXT = { auto: 'list.viewAuto', columns: 'list.viewColumns', compact: 'list.viewCompact' } as const satisfies Record<ListView, string>

const TAGS_SHOWN = 2

/** Buttons in a row: a press keeps the keyboard in the list, the click leaves the selection as it is. */
const apart = {
  onMouseDown: (e: ReactMouseEvent): void => e.preventDefault(),
  onClick: (e: ReactMouseEvent): void => e.stopPropagation()
}

/** At the end of the title's line: the first tags, and how many more. */
function Tags({ tags }: { tags: string[] }): ReactNode {
  if (!tags.length) return null
  return (
    <span className="compact-tags" title={tags.join('\n')}>
      {tags.slice(0, TAGS_SHOWN).map((tag) => (
        <span key={tag} className="tag">
          {tag}
        </span>
      ))}
      {tags.length > TAGS_SHOWN && <span className="compact-more">+{tags.length - TAGS_SHOWN}</span>}
    </span>
  )
}

/** An entry in a compact list (CR-099), as on the Overview page; `wide`: with its URL and expiry. `row-blank`: where a press starts a rectangle. */
function CompactRow({ e, icons, searching, wide }: { e: EntryRow; icons: ReturnType<typeof useCustomIcons>; searching: boolean; wide: boolean }): ReactNode {
  return (
    <>
      <ItemIcon icons={icons} n={e.icon} custom={e.customIcon} size={24} />
      <div className="compact-text row-blank">
        <div className="compact-title row-blank">
          <strong className="cell-text">{e.title || t('untitled')}</strong>
          {e.attachments > 0 && <FilesMark n={e.attachments} />}
          <Marks e={e} />
          <Tags tags={e.tags} />
        </div>
        <div className="compact-line row-blank">
          <span className="row-blank">
            <span className="cell-text" title={e.userName && t('list.copyTip')} onDoubleClick={() => void copyField('UserName', e.id)}>
              {e.userName}
            </span>
          </span>
          <span className={`row-blank${wide ? '' : ' compact-only-actions'}`}>
            {wide && (
              <span className="cell-text compact-url" title={e.url && `${e.url}\n${t('list.copyTip')}`} onDoubleClick={() => void copyField('URL', e.id)}>
                {e.url}
              </span>
            )}
            {wide && /^https?:\/\//i.test(e.url) && (
              <span className="compact-actions" {...apart}>
                <button className="icon-button" title={t('field.open')} aria-label={t('field.open')} tabIndex={-1} onClick={() => (window.open(e.url), noteUsed(e.id))}>
                  <Glyph name="link" size={14} />
                </button>
              </span>
            )}
            <span className="compact-actions compact-copy" {...apart}>
              <CopyActions row={e} tabIndex={-1} />
            </span>
          </span>
        </div>
        <small className="compact-line row-blank">
          <span className="row-blank">
            <span title={e.modified ? formatDate(new Date(e.modified)) : undefined}>{e.modified ? formatAgo(e.modified) : ''}</span>
            {searching && e.groupPath && (
              <span className="cell-text" title={`${e.groupPath}\n${t('list.groupTip')}`} onDoubleClick={() => void showInGroup(e.id)}>
                {` · ${e.groupPath}`}
              </span>
            )}
          </span>
          {wide && <span className="row-blank compact-expiry">{e.expires !== null && <span className="cell-text">{t(e.expired ? 'list.expiredOn' : 'list.expiresOn', { date: formatDate(new Date(e.expires)) })}</span>}</span>}
        </small>
      </div>
    </>
  )
}

export function EntryTable(): ReactNode {
  // Above the list: always without a toolbar; else when the toolbar has no search bar, shown by Search or Find (CR-071).
  const listSearch = useStore((s) => s.settings.toolbarStyle === 'hidden' || (!toolbarHasSearch(s.settings) && (s.listSearch || !!s.search)))
  const { docId, selectedGroupId, selectedEntryId, multi, search, searchOptions, focus, held } = useStore()
  const expired = useExpired()
  const icons = useCustomIcons()
  const manyGroups = multi?.kind === 'group'
  const searching = !!search.trim()
  const [sort, setSort] = useState<{ col: ColumnId; asc: boolean }>({ col: 'title', asc: true })
  const [layout, setLayoutState] = useState(loadLayout)
  const setLayout = (next: ColumnLayout): void => {
    setLayoutState(next)
    storeLayout(next)
  }
  const { widths, hidden, fit } = layout
  const bodyRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const view = useStore((s) => s.settings.listView)
  const [narrow, setNarrow] = useState(false)
  const compact = view === 'auto' ? narrow : view === 'compact'
  useLayoutEffect(() => {
    const el = listRef.current!
    const measure = (): void => {
      if (el.clientWidth) setNarrow(el.clientWidth < COMPACT_BELOW)
    }
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  // The rows change height: the selected one stays in view.
  useLayoutEffect(() => {
    bodyRef.current?.querySelector('.tr.selected, .tr.selected-inactive')?.scrollIntoView({ block: 'nearest' })
  }, [compact])
  useMinute(compact)

  // After tags changed (CR-053), the list keeps the entries it showed until another search or group.
  const request: EngineRequest | null =
    !docId || manyGroups
      ? null
      : held
        ? { action: 'rows', doc: docId, ids: held.ids, group: selectedGroupId }
        : searching
          ? { action: 'entries', doc: docId, group: selectedGroupId, query: search, options: { ...searchOptions } }
          : selectedGroupId
            ? { action: 'entries', doc: docId, group: selectedGroupId, query: '', options: {} }
            : null
  // Asked again when entries expire as time passes: they move in the list.
  const listed = useVault<EntryRow[]>(request, expired)
  // Until the first answer: nothing to show, and the selection is left as it is.
  const loading = !!request && listed === undefined
  const entries = useMemo(() => {
    const dir = sort.asc ? 1 : -1
    return [...(listed ?? [])].sort((a, b) => {
      const x = sortValue(a, sort.col)
      const y = sortValue(b, sort.col)
      return x < y ? -dir : x > y ? dir : 0
    })
  }, [listed, sort])

  const shown = useMemo<Rows>(() => ({ all: entries.map((e) => e.id), allowed: () => true }), [entries])
  useEffect(() => {
    if (!loading) pruneSelection('entry', shown)
  }, [shown, multi, loading])
  const selectedIds = multi?.kind === 'entry' ? new Set(multi.ids) : new Set([selectedEntryId])

  // The Group column only makes sense in search results, which span several groups.
  const visible = columns.filter((c) => !hidden.includes(c.id) && (c.id !== 'group' || searching))
  const widthOf = (c: Column): number => (c.icon ? c.width : (widths[c.id] ?? c.width))
  // Fixed: every column keeps its width and the list scrolls sideways; a filler pads the rows.
  // Fit: columns share the list's width in proportion to their widths, down to a minimum.
  const template = fit
    ? `${visible.map((c) => (c.icon ? `${c.width}px` : `minmax(${MIN_COLUMN_WIDTH + 20}px, ${widthOf(c)}fr)`)).join(' ')} 0px`
    : `${visible.map((c) => `${widthOf(c)}px`).join(' ')} minmax(0, 1fr)`
  const rowWidth = `max(100%, ${visible.reduce((sum, c) => sum + (c.icon ? c.width : fit ? MIN_COLUMN_WIDTH + 20 : widthOf(c)), 0)}px)`
  const index = entries.findIndex((e) => e.id === selectedEntryId)

  const startResize = (e: ReactPointerEvent, col: Column): void => {
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget as HTMLElement
    handle.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const startWidth = Math.round(handle.parentElement!.getBoundingClientRect().width)
    let latest = widths
    if (fit) {
      // Weights become the widths on screen, so the dragged column follows the pointer.
      const cells = [...handle.closest('.table-header')!.querySelectorAll<HTMLElement>('.th[data-col]')]
      latest = { ...widths }
      for (const cell of cells) if (!columns.find((c) => c.id === cell.dataset.col)?.icon) latest[cell.dataset.col as ColumnId] = Math.round(cell.getBoundingClientRect().width)
    }
    const move = (ev: PointerEvent): void => {
      latest = { ...latest, [col.id]: Math.max(MIN_COLUMN_WIDTH, Math.round(startWidth + ev.clientX - startX)) }
      setLayoutState((l) => ({ ...l, widths: latest }))
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      setLayout({ ...layout, widths: latest })
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }

  const resetWidth = (col: Column): void => {
    const next = { ...widths }
    delete next[col.id]
    setLayout({ ...layout, widths: next })
  }

  const viewMenu: ContextMenuItem[] = [{ type: 'separator' }, { label: t('list.view'), submenu: LIST_VIEWS.map((v) => ({ id: `view:${v}`, label: t(VIEW_TEXT[v]), checked: view === v })) }]
  /** One of `viewMenu` chosen. */
  const setView = (choice: string | null): boolean => {
    const next = LIST_VIEWS.find((v) => choice === `view:${v}`)
    if (next) void updateSettings({ listView: next })
    return !!next
  }

  const headerMenu = async (): Promise<void> => {
    const items: ContextMenuItem[] = [
      ...columns.map((c) => ({
        id: `col:${c.id}`,
        label: c.id === 'group' ? t('list.groupColumn') : c.icon ? t('list.filesColumn') : t(c.label),
        checked: !hidden.includes(c.id),
        enabled: c.id !== 'title'
      })),
      { type: 'separator' },
      { id: 'fit', label: t('list.fit'), checked: fit },
      { id: 'reset', label: t('list.reset'), enabled: Object.keys(widths).length > 0 },
      ...viewMenu
    ]
    const choice = await window.keestore.showContextMenu(items)
    if (setView(choice)) return
    if (choice === 'fit') setLayout({ ...layout, fit: !fit })
    else if (choice === 'reset') setLayout({ ...layout, widths: {} })
    else if (choice?.startsWith('col:')) {
      const id = choice.slice(4) as ColumnId
      if (id === 'title') return
      setLayout({ ...layout, hidden: hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id] })
      if (sort.col === id) setSort({ col: 'title', asc: true })
    }
  }

  /** A compact list has no column headers to click. */
  const sortMenu = async (): Promise<void> => {
    const choice = await window.keestore.showContextMenu([
      ...columns.filter((c) => c.id !== 'password' && (c.id !== 'group' || searching)).map((c) => ({ id: c.id, label: c.icon ? t('list.filesColumn') : t(c.label), checked: sort.col === c.id })),
      { type: 'separator' },
      { id: 'asc', label: t('list.ascending'), checked: sort.asc },
      { id: 'desc', label: t('list.descending'), checked: !sort.asc },
      ...viewMenu
    ])
    if (setView(choice)) return
    if (choice === 'asc' || choice === 'desc') return setSort({ ...sort, asc: choice === 'asc' })
    const col = columns.find((c) => c.id === choice)
    // The newest first, and the entries with attachments.
    if (col && col.id !== sort.col) setSort({ col: col.id, asc: !col.icon && col.id !== 'modified' })
  }

  // Rectangle selection (CR-062): a press on empty space, or on an unselected row away from its text,
  // draws a rectangle; the rows it touches are selected as it moves. A press on a selected row drags them.
  const [band, setBand] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const banded = useRef(false)
  const startBand = (e: ReactMouseEvent): void => {
    const body = bodyRef.current
    const target = e.target as HTMLElement
    if (!body || e.button !== 0 || target.closest('.table-header')) return
    const row = target.closest<HTMLElement>('.tr')
    if (row && (selectedIds.has(row.dataset.id ?? '') || !(target === row || target.classList.contains('td') || target.classList.contains('row-blank')))) return
    // An edit with changes asks first: a row click does that, the rectangle doesn't start.
    if (useStore.getState().draftChanged) return
    e.preventDefault()
    body.focus()
    const mode = modKey(e) ? 'toggle' : e.shiftKey ? 'add' : 'replace'
    const base = selectionOf('entry')
    const origin = body.getBoundingClientRect()
    const at = (x: number, y: number): { x: number; y: number } => ({
      x: Math.max(0, Math.min(body.scrollWidth, x - origin.left + body.scrollLeft)),
      y: Math.max(HEADER_HEIGHT, Math.min(body.scrollHeight, y - origin.top + body.scrollTop))
    })
    const start = at(e.clientX, e.clientY)
    let pointer = { x: e.clientX, y: e.clientY }
    let moved = false
    let frame = 0
    const spans = (): RowSpan[] =>
      [...body.querySelectorAll<HTMLElement>('.tr[data-id]')].map((r) => {
        const top = r.getBoundingClientRect().top - origin.top + body.scrollTop
        return { id: r.dataset.id ?? '', top, bottom: top + r.offsetHeight }
      })
    const update = (): void => {
      const end = at(pointer.x, pointer.y)
      setBand({ left: Math.min(start.x, end.x), top: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) })
      select('entry', byRectangle(base, rowsHit(spans(), start.y, end.y), mode, end.y >= start.y, shown))
    }
    // Near the top or bottom edge the list scrolls, faster as the pointer goes further, and the rectangle follows.
    const scroll = (): void => {
      const above = origin.top + HEADER_HEIGHT + SCROLL_EDGE - pointer.y
      const below = pointer.y - (origin.bottom - SCROLL_EDGE)
      const step = above > 0 ? -Math.ceil(above / 3) : below > 0 ? Math.ceil(below / 3) : 0
      const before = body.scrollTop
      if (step) body.scrollTop += step
      if (body.scrollTop !== before) update()
      frame = requestAnimationFrame(scroll)
    }
    const move = (ev: MouseEvent): void => {
      pointer = { x: ev.clientX, y: ev.clientY }
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < BAND_THRESHOLD) return
      if (!moved) frame = requestAnimationFrame(scroll)
      moved = true
      update()
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      cancelAnimationFrame(frame)
      setBand(null)
      if (moved) {
        // The click that follows the release must not select the row under the pointer.
        banded.current = true
        setTimeout(() => (banded.current = false))
      } else if (!row && mode === 'replace') {
        // A click on empty space clears the selection: the inspector shows the group.
        select('entry', NO_SELECTION)
      }
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.shiftKey && !e.altKey && !modKey(e)) {
      if (selectedEntryId || multi?.kind === 'entry') {
        e.preventDefault()
        select('entry', NO_SELECTION)
      }
      return
    }
    if (modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      return select('entry', selectAll(shown))
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    if (e.shiftKey) {
      const s = extendBy(selectionOf('entry'), e.key === 'ArrowDown' ? 1 : -1, shown)
      select('entry', s)
      bodyRef.current?.querySelector(`[data-id="${s.lead}"]`)?.scrollIntoView({ block: 'nearest' })
      return
    }
    const next = entries[Math.max(0, Math.min(entries.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) {
      selectEntry(next.id)
      bodyRef.current?.querySelector(`[data-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  }

  // Files dropped from outside go to the entry of the row under the pointer (CR-051).
  const rowUnder = (target: EventTarget): string | null => (target as HTMLElement).closest<HTMLElement>('.tr')?.dataset.id ?? null
  const [fileOver, setFileOver] = useState<string | null>(null)

  return (
    <div ref={listRef} className={`entry-table${compact ? ' compact' : ''}${focus === 'entry' ? ' has-focus' : ''}`}>
      {listSearch && <SearchBox />}
      <div
        className="table-body"
        ref={bodyRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onMouseDown={startBand}
        onDragOver={(e) => {
          if (!carriesFiles(e)) return
          const id = rowUnder(e.target)
          if (id !== fileOver) setFileOver(id)
          if (!id) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }}
        onDragLeave={(e) => {
          if (carriesFiles(e) && !bodyRef.current?.contains(e.relatedTarget as Node | null)) setFileOver(null)
        }}
        onDrop={(e) => {
          if (!carriesFiles(e)) return
          setFileOver(null)
          const id = rowUnder(e.target)
          if (!id) return
          e.preventDefault()
          const passkeys = droppedPasskeys(e.dataTransfer)
          if (passkeys) return void importPasskeys(passkeys, id)
          void readDropped(e.dataTransfer).then(({ files, folders }) => attachFiles(id, files, folders))
        }}
        onFocus={() => setFocus('entry')}
        onContextMenu={(e) => {
          e.preventDefault()
          const row = (e.target as HTMLElement).closest<HTMLElement>('.tr')
          bodyRef.current?.focus()
          entryContextMenu(row?.dataset.id ?? null)
        }}
      >
        <div
          className="table-header"
          style={compact ? undefined : { gridTemplateColumns: template, width: rowWidth }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void (compact ? sortMenu() : headerMenu())
          }}
        >
          {compact ? (
            <button className="th-label" onClick={() => void sortMenu()}>
              <span className="cell-text">{t('list.sort', { name: sort.col === 'files' ? t('list.filesColumn') : t(sort.col) })}</span>
              <span className="sort-arrow">{sort.asc ? '▲' : '▼'}</span>
            </button>
          ) : visible.map((c) => (
            <div key={c.id} data-col={c.id} className={`th${sort.col === c.id ? ' sorted' : ''}${c.icon ? ' th-icon' : ''}`}>
              <button
                className="th-label"
                title={c.icon ? t('list.filesColumn') : undefined}
                aria-label={c.icon ? t('list.filesColumn') : undefined}
                // Entries with attachments come first on the first click.
                onClick={() => setSort((s) => ({ col: c.id, asc: s.col === c.id ? !s.asc : !c.icon }))}
              >
                {c.icon ? <Glyph name="paperclip" size={13} /> : <span className="cell-text">{t(c.label)}</span>}
                {sort.col === c.id && !c.icon && <span className="sort-arrow">{sort.asc ? '▲' : '▼'}</span>}
              </button>
              {!c.icon && <span className="col-resize" title={t('list.resize')} onPointerDown={(e) => startResize(e, c)} onDoubleClick={() => resetWidth(c)} />}
            </div>
          ))}
          {!compact && <div className="th th-filler" />}
        </div>
        {entries.map((e) => {
          const id = e.id
          const colors = rowColorsOf(e.fgColor ?? undefined, e.bgColor ?? undefined)
          return (
            <div
              key={id}
              data-id={id}
              className={`tr${selectedIds.has(id) ? (focus === 'entry' ? ' selected' : ' selected-inactive') : colors ? ' colored' : ''}${e.expired ? ' expired' : ''}${fileOver === id ? ' file-over' : ''}`}
              style={{ ...(compact ? {} : { gridTemplateColumns: template, width: rowWidth }), ...(colors && !selectedIds.has(id) ? colors : {}) }}
              draggable
              onDragStart={(ev) => startDrag(ev, 'entry', id)}
              onClick={(ev) => {
                if (banded.current) return
                if (ev.shiftKey) select('entry', extendTo(selectionOf('entry'), id, shown))
                else if (modKey(ev)) select('entry', toggle(selectionOf('entry'), id, shown))
                else selectEntry(id)
                bodyRef.current?.focus()
              }}
            >
              {compact ? <CompactRow e={e} icons={icons} searching={searching} wide={!narrow} /> : visible.map((c) => (
                <div
                  key={c.id}
                  className={`td td-${c.id}`}
                  title={c.copy ? t('list.copyTip') : c.id === 'group' ? `${c.value(e)}\n${t('list.groupTip')}` : undefined}
                  onDoubleClick={() => {
                    if (c.copy) void copyField(c.copy, id)
                    else if (c.id === 'group') void showInGroup(id)
                  }}
                >
                  {c.id === 'title' && <ItemIcon icons={icons} n={e.icon} custom={e.customIcon} />}
                  {c.icon ? (
                    e.attachments > 0 && <FilesMark n={e.attachments} />
                  ) : (
                    <span className="cell-text">{c.value(e)}</span>
                  )}
                  {c.id === 'title' && <Marks e={e} />}
                </div>
              ))}
            </div>
          )
        })}
        {band && <div className="select-rect" style={band} />}
        {entries.length === 0 && !loading && <div className="table-empty">{manyGroups ? t('list.manyGroups') : searching ? t('list.noMatch') : t('list.empty')}</div>}
      </div>
      <div className="table-footer">
        <span className="footer-text">
          {searching ? t('list.matching', { n: entries.length, query: search }) : manyGroups ? '' : t('count.entries', { n: entries.length })}
          {multi?.kind === 'entry' && ` · ${t('many.entries', { n: multi.ids.length })}`}
        </span>
        {expired > 0 && (
          <button className="footer-warning" title={t('list.expiredTip')} onClick={() => runCondition('is:expired')}>
            <Glyph name="warning" size={12} />
            {t('list.expired', { n: expired })}
          </button>
        )}
        <ClipboardCountdown />
      </div>
    </div>
  )
}
