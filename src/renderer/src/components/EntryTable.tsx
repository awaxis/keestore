import { formatDate, t } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import { carriesFiles, readDropped } from '../fileDrop'
import { attachFiles, copyField, entryContextMenu, pruneSelection, select, selectEntry, runCondition, selectionOf, setFocus, showInGroup, useStore } from '../store'
import type { ContextMenuItem } from '@shared/api'
import { extendBy, extendTo, selectAll, toggle, type Rows } from '../selection'
import { modKey, startDrag } from './GroupTree'
import { pathText } from '../kdbx/groupPath'
import { useExpired } from '../useExpired'
import { ClipboardCountdown } from './ClipboardCountdown'
import { Glyph, ItemIcon } from './Icons'
import { useCustomIcons } from '../vaultLink'
import { SearchBox } from './SearchBox'
import * as Q from '../kdbx/search'
import { hasPasskey } from '../kdbx/passkey'

type ColumnId = 'files' | 'title' | 'username' | 'password' | 'url' | 'group' | 'modified'

interface Column {
  id: ColumnId
  label: 'files' | 'title' | 'username' | 'password' | 'url' | 'group' | 'modified'
  /** Default width in pixels. */
  width: number
  value: (e: K.Entry) => string
  /** Field copied when the cell is double-clicked. */
  copy?: 'UserName' | 'Password' | 'URL'
  /** A narrow column of icons: its width can't be changed, and its header is an icon. */
  icon?: 'files'
}

const columns: Column[] = [
  // A paper clip on entries with attachments (CR-029), to find them at a glance.
  { id: 'files', label: 'files', width: 26, value: (e) => (e.binaries.size ? String(e.binaries.size) : ''), icon: 'files' },
  { id: 'title', label: 'title', width: 200, value: (e) => K.fieldText(e, 'Title') },
  { id: 'username', label: 'username', width: 150, value: (e) => K.fieldText(e, 'UserName'), copy: 'UserName' },
  { id: 'password', label: 'password', width: 100, value: (e) => (K.fieldText(e, 'Password') ? '••••••••' : ''), copy: 'Password' },
  { id: 'url', label: 'url', width: 180, value: (e) => K.fieldText(e, 'URL'), copy: 'URL' },
  { id: 'group', label: 'group', width: 120, value: (e) => (e.parentGroup ? pathText(e.parentGroup) : '') },
  { id: 'modified', label: 'modified', width: 150, value: (e) => (e.times.lastModTime ? formatDate(e.times.lastModTime) : '') }
]

const MIN_COLUMN_WIDTH = 40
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

/** The held list's entries still there; those deleted since leave it, unless the Recycle Bin itself is shown. */
function heldEntries(db: K.Kdbx, ids: string[], group: K.Group | undefined): K.Entry[] {
  const bin = K.recycleBin(db)
  const binShown = !!group && K.isInside(group, bin)
  const byId = new Map<string, K.Entry>()
  for (const e of db.getDefaultGroup().allEntries()) if (binShown || !K.isInside(e, bin)) byId.set(e.uuid.id, e)
  return ids.flatMap((id) => byId.get(id) ?? [])
}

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

function sortValue(e: K.Entry, col: ColumnId): string | number {
  if (col === 'modified') return e.times.lastModTime?.getTime() ?? 0
  if (col === 'password') return 0
  if (col === 'files') return e.binaries.size
  return columns.find((c) => c.id === col)!.value(e).toLowerCase()
}

export function EntryTable(): ReactNode {
  const toolbarHidden = useStore((s) => s.settings.toolbarStyle === 'hidden')
  const { db, rev, selectedGroupId, selectedEntryId, multi, search, searchOptions, focus, held } = useStore()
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

  const entries = useMemo(() => {
    if (!db || manyGroups) return []
    // After tags changed (CR-053), the list keeps the entries it showed until another search or group.
    const list = held
      ? heldEntries(db, held.ids, K.findGroup(db, selectedGroupId))
      : searching
        ? Q.searchEntries(db, search, searchOptions, K.findGroup(db, selectedGroupId))
        : (K.findGroup(db, selectedGroupId)?.entries ?? [])
    const dir = sort.asc ? 1 : -1
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.col)
      const y = sortValue(b, sort.col)
      return x < y ? -dir : x > y ? dir : 0
    })
    // `rev` changes whenever the database is mutated in place.
  }, [db, rev, selectedGroupId, manyGroups, search, searchOptions, sort, expired, held])

  const shown = useMemo<Rows>(() => ({ all: entries.map((e) => e.uuid.id), allowed: () => true }), [entries])
  useEffect(() => pruneSelection('entry', shown), [shown, multi])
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
  const index = entries.findIndex((e) => e.uuid.id === selectedEntryId)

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
      { id: 'reset', label: t('list.reset'), enabled: Object.keys(widths).length > 0 }
    ]
    const choice = await window.keestore.showContextMenu(items)
    if (choice === 'fit') setLayout({ ...layout, fit: !fit })
    else if (choice === 'reset') setLayout({ ...layout, widths: {} })
    else if (choice?.startsWith('col:')) {
      const id = choice.slice(4) as ColumnId
      if (id === 'title') return
      setLayout({ ...layout, hidden: hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id] })
      if (sort.col === id) setSort({ col: 'title', asc: true })
    }
  }

  const onKeyDown = (e: KeyboardEvent): void => {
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
      selectEntry(next.uuid.id)
      bodyRef.current?.querySelector(`[data-id="${next.uuid.id}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  }

  // Files dropped from outside go to the entry of the row under the pointer (CR-051).
  const rowUnder = (target: EventTarget): string | null => (target as HTMLElement).closest<HTMLElement>('.tr')?.dataset.id ?? null
  const [fileOver, setFileOver] = useState<string | null>(null)

  return (
    <div className={`entry-table${focus === 'entry' ? ' has-focus' : ''}`}>
      {toolbarHidden && <SearchBox />}
      <div
        className="table-body"
        ref={bodyRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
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
          style={{ gridTemplateColumns: template, width: rowWidth }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            void headerMenu()
          }}
        >
          {visible.map((c) => (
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
          <div className="th th-filler" />
        </div>
        {entries.map((e) => {
          const id = e.uuid.id
          const colors = K.rowColors(e)
          return (
            <div
              key={id}
              data-id={id}
              className={`tr${selectedIds.has(id) ? (focus === 'entry' ? ' selected' : ' selected-inactive') : colors ? ' colored' : ''}${K.isExpired(e) ? ' expired' : ''}${fileOver === id ? ' file-over' : ''}`}
              style={{ gridTemplateColumns: template, width: rowWidth, ...(colors && !selectedIds.has(id) ? colors : {}) }}
              draggable
              onDragStart={(ev) => startDrag(ev, 'entry', id)}
              onClick={(ev) => {
                if (ev.shiftKey) select('entry', extendTo(selectionOf('entry'), id, shown))
                else if (modKey(ev)) select('entry', toggle(selectionOf('entry'), id, shown))
                else selectEntry(id)
                bodyRef.current?.focus()
              }}
            >
              {visible.map((c) => (
                <div
                  key={c.id}
                  className={`td td-${c.id}`}
                  title={c.copy ? t('list.copyTip') : c.id === 'group' ? `${c.value(e)}\n${t('list.groupTip')}` : undefined}
                  onDoubleClick={() => {
                    if (c.copy) void copyField(c.copy, id)
                    else if (c.id === 'group') showInGroup(id)
                  }}
                >
                  {c.id === 'title' && <ItemIcon icons={icons} n={e.icon ?? 0} custom={e.customIcon?.id} />}
                  {c.icon ? (
                    e.binaries.size > 0 && (
                      <span className="files-mark" title={t('count.files', { n: e.binaries.size })} aria-label={t('count.files', { n: e.binaries.size })}>
                        <Glyph name="paperclip" size={13} />
                      </span>
                    )
                  ) : (
                    <span className="cell-text">{c.value(e)}</span>
                  )}
                  {c.id === 'title' && hasPasskey(e) && (
                    <span className="passkey-mark" title={t('passkey.title')}>
                      <Glyph name="passkey" size={13} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          )
        })}
        {entries.length === 0 && <div className="table-empty">{manyGroups ? t('list.manyGroups') : searching ? t('list.noMatch') : t('list.empty')}</div>}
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
