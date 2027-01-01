import { t } from '@shared/i18n'
import { isShareLocation } from '@shared/share'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import type { DocInfo, GroupView } from '@shared/engine'
import type { Place } from '../kdbx/database'
import { useCustomIcons, useVault } from '../vaultLink'
import { groupContextMenu, moveItems, pruneSelection, select, selectGroup, selectionOf, setFocus, showOverview, toggleExpanded, useStore } from '../store'
import { extendBy, extendTo, selectAll, toggle, type Rows } from '../selection'
import { Glyph, ItemIcon } from './Icons'
import { SearchesAndTags } from './SearchesAndTags'
import { DEFAULT_SHARE, ROW, shareFor, topHeight, type Space } from '../sidebarSplit'
import { dropPlace } from '../dropPlace'

interface Row {
  group: GroupView
  depth: number
  hasChildren: boolean
  open: boolean
}

export const DRAG_TYPE = 'application/x-keestore-item'
/** Also set when groups are dragged: a drag over a row can't read the data, only its types. */
export const GROUPS_TYPE = 'application/x-keestore-groups'

const isMac = window.keestore.platform === 'darwin'

/** Cmd on macOS, Ctrl elsewhere. */
export const modKey = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => (isMac ? e.metaKey : e.ctrlKey)

/** Drags the row, or the whole selection when the row is part of one. */
export function startDrag(e: DragEvent, kind: 'entry' | 'group', id: string): void {
  const { ids } = selectionOf(kind)
  const dragged = ids.includes(id) ? ids : [id]
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind, ids: dragged }))
  if (kind === 'group') e.dataTransfer.setData(GROUPS_TYPE, '1')
  if (dragged.length < 2) return
  const label = document.createElement('div')
  label.className = 'drag-count'
  label.textContent = t(kind === 'entry' ? 'count.entries' : 'count.groups', { n: dragged.length })
  document.body.append(label)
  e.dataTransfer.setDragImage(label, -12, -4)
  // The browser has drawn it by then.
  setTimeout(() => label.remove())
}

/** The rows shown: the groups (parents first, as the vault lists them) under the open ones. */
function flatten(groups: GroupView[], expanded: Set<string>): Row[] {
  const children = new Map<string, GroupView[]>()
  for (const g of groups) if (g.parent !== null) children.set(g.parent, [...(children.get(g.parent) ?? []), g])
  const rows: Row[] = []
  const walk = (g: GroupView, depth: number): void => {
    const open = expanded.has(g.id)
    const kids = children.get(g.id) ?? []
    rows.push({ group: g, depth, hasChildren: kids.length > 0, open })
    if (!open) return
    // The recycle bin always goes last.
    ;[...kids.filter((c) => !c.recycleBin), ...kids.filter((c) => c.recycleBin)].forEach((c) => walk(c, depth + 1))
  }
  if (groups[0]) walk(groups[0], 0)
  return rows
}

const SPLIT_KEY = 'keestore.sidebarSplit'

function loadShare(): number {
  try {
    const v = Number(localStorage.getItem(SPLIT_KEY))
    return v > 0 && v < 1 ? v : DEFAULT_SHARE
  } catch {
    return DEFAULT_SHARE
  }
}

function saveShare(v: number): void {
  try {
    localStorage.setItem(SPLIT_KEY, String(v))
  } catch {
    /* layout preference only */
  }
}

/**
 * The sidebar's two panes (CR-033), each with a fixed title and scrolling on its own: Searches & Tags,
 * then the group tree. Measures what the top pane's content needs, so it never takes more.
 */
function useSplit(doc: unknown): {
  refs: { head: RefObject<HTMLDivElement | null>; sidebar: RefObject<HTMLDivElement | null>; title: RefObject<HTMLDivElement | null>; body: RefObject<HTMLDivElement | null>; splitter: RefObject<HTMLDivElement | null> }
  top: number | undefined
  space: Space
  share: number
  setShare: (v: number, keep?: boolean) => void
} {
  /** The Overview row, above both panes (CR-096); none for a share. */
  const head = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const splitter = useRef<HTMLDivElement>(null)
  const [space, setSpace] = useState<Space>({ total: 0, title: 0, content: 0 })
  const [share, setShareState] = useState(loadShare)
  useLayoutEffect(() => {
    const measure = (): void => {
      if (!sidebar.current || !title.current || !body.current) return
      const next = {
        total: sidebar.current.clientHeight - (head.current?.offsetHeight ?? 0) - (splitter.current?.offsetHeight ?? 0),
        title: title.current.offsetHeight,
        content: title.current.offsetHeight + body.current.offsetHeight
      }
      setSpace((s) => (s.total === next.total && s.title === next.title && s.content === next.content ? s : next))
    }
    const watch = new ResizeObserver(measure)
    for (const el of [sidebar.current, title.current, body.current]) if (el) watch.observe(el)
    measure()
    return () => watch.disconnect()
  }, [doc])
  const setShare = (v: number, keep = true): void => {
    setShareState(v)
    if (keep) saveShare(v)
  }
  return { refs: { head, sidebar, title, body, splitter }, top: space.total > 0 ? topHeight(share, space) : undefined, space, share, setShare }
}

export function GroupTree(): ReactNode {
  const { docId, expanded, selectedGroupId, multi, focus, search, searchOptions, overview } = useStore()
  const isShare = useStore((s) => isShareLocation(s.filePath))
  const listRef = useRef<HTMLDivElement>(null)
  const groups = useVault<GroupView[]>(docId ? { action: 'groups', doc: docId } : null)
  const docs = useVault<DocInfo[]>(docId ? { action: 'docs' } : null)
  const icons = useCustomIcons()
  const rows = useMemo(() => (groups ? flatten(groups, expanded) : []), [groups, expanded])
  const root = groups?.[0]
  const bin = groups?.find((g) => g.recycleBin)
  // The root and the bin are never part of a multiple selection.
  const shown = useMemo<Rows>(() => {
    const special = new Set([root?.id, bin?.id])
    return { all: rows.map((r) => r.group.id), allowed: (id) => !special.has(id) }
  }, [rows, root, bin])
  useEffect(() => pruneSelection('group', shown), [shown, multi])
  // Measured again once the tree is shown: at unlock, and for another tab.
  const split = useSplit(groups ? docId : null)
  /** The row a drag is over and where it would drop (CR-038). */
  const [drop, setDrop] = useState<{ id: string; place: Place } | null>(null)

  // A drag that ends anywhere, dropped or not, leaves no mark.
  useEffect(() => {
    if (!drop) return
    const clear = (): void => setDrop(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [drop])
  if (!docId || !groups) return null
  const title = docs?.find((d) => d.doc === docId)?.title
  const selectedIndex = rows.findIndex((r) => r.group.id === selectedGroupId)
  // Search results span the whole database, unless they are limited to the selected group.
  const highlightSelection = !overview && (!search.trim() || searchOptions.groupOnly)

  const selectedIds = multi?.kind === 'group' ? new Set(multi.ids) : new Set([selectedGroupId])

  const onKeyDown = (e: KeyboardEvent): void => {
    if (highlightSelection && e.shiftKey && !e.altKey && !modKey(e) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      return select('group', extendBy(selectionOf('group'), e.key === 'ArrowDown' ? 1 : -1, shown))
    }
    if (highlightSelection && modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      // Not what is in the bin: deleting the selection would delete it for good.
      const inBin = new Set(rows.filter((r) => r.group.inRecycleBin).map((r) => r.group.id))
      return select('group', selectAll({ all: shown.all, allowed: (id) => shown.allowed(id) && !inBin.has(id) }))
    }
    const row = rows[selectedIndex]
    if (!row) return
    const go = (i: number): void => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))]
      if (r) selectGroup(r.group.id)
    }
    switch (e.key) {
      case 'ArrowDown':
        go(selectedIndex + 1)
        break
      case 'ArrowUp':
        go(selectedIndex - 1)
        break
      case 'ArrowRight':
        if (row.hasChildren && !row.open) toggleExpanded(row.group.id, true)
        else if (row.hasChildren) go(selectedIndex + 1)
        break
      case 'ArrowLeft':
        if (row.open && row.hasChildren) toggleExpanded(row.group.id, false)
        else if (row.group.parent) selectGroup(row.group.parent)
        break
      default:
        return
    }
    e.preventDefault()
  }

  const placeOf = (e: DragEvent, target: GroupView): Place => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return dropPlace(e.clientY - rect.top, rect.height, {
      groups: e.dataTransfer.types.includes(GROUPS_TYPE),
      root: target.parent === null,
      bin: target.recycleBin
    })
  }

  const onDragOver = (e: DragEvent, target: GroupView): void => {
    if (!e.dataTransfer.types.includes(DRAG_TYPE)) return
    e.preventDefault()
    const place = placeOf(e, target)
    const id = target.id
    if (drop?.id !== id || drop.place !== place) setDrop({ id, place })
  }

  const onDrop = (e: DragEvent, target: GroupView): void => {
    setDrop(null)
    const raw = e.dataTransfer.getData(DRAG_TYPE)
    if (!raw) return
    e.preventDefault()
    const { kind, ids } = JSON.parse(raw) as { kind: 'entry' | 'group'; ids: string[] }
    moveItems(kind, ids, target.id, kind === 'group' ? placeOf(e, target) : 'into')
  }


  const { refs, top, space } = split
  /** Drags the splitter: the top pane follows the pointer. */
  const onSplitterDown = (e: ReactPointerEvent): void => {
    if (e.button !== 0 || top === undefined) return
    e.preventDefault()
    const startY = e.clientY
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing-rows')
    let last = split.share
    const move = (ev: PointerEvent): void => {
      last = shareFor(top + ev.clientY - startY, space)
      split.setShare(last, false)
    }
    const up = (): void => {
      document.body.classList.remove('resizing-rows')
      split.setShare(last)
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }
  const onSplitterKey = (e: KeyboardEvent): void => {
    if (top === undefined || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
    e.preventDefault()
    split.setShare(shareFor(top + (e.key === 'ArrowDown' ? ROW : -ROW), space))
  }

  return (
    <div className={`sidebar${focus === 'group' ? ' has-focus' : ''}`} ref={refs.sidebar}>
      {!isShare && (
        <div className="overview-head" ref={refs.head}>
          <button className={`tree-row overview-row${overview ? ' selected' : ''}`} aria-current={overview ? 'page' : undefined} title={t('overview.tip')} onClick={showOverview}>
            <Glyph name="home" size={14} />
            <span className="tree-label">{t('overview')}</span>
          </button>
        </div>
      )}
      <div className="sidebar-pane sidebar-top" style={top === undefined ? undefined : { height: top }}>
        <div className="sidebar-header" ref={refs.title}>
          {t('sidebar.title')}
        </div>
        <div className="sidebar-scroll">
          <div ref={refs.body}>
            <SearchesAndTags />
          </div>
        </div>
      </div>
      <div
        className="splitter horizontal"
        ref={refs.splitter}
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('sidebar.splitter')}
        aria-valuenow={top === undefined || !space.total ? undefined : Math.round((top / space.total) * 100)}
        tabIndex={0}
        title={t('sidebar.splitter')}
        onPointerDown={onSplitterDown}
        onDoubleClick={() => split.setShare(DEFAULT_SHARE)}
        onKeyDown={onSplitterKey}
      />
      <div className="sidebar-pane sidebar-bottom">
        <div className="sidebar-header">{title || t('database')}</div>
        <div className="sidebar-scroll">
          <div
            className="tree"
            role="tree"
            aria-multiselectable
            tabIndex={0}
            ref={listRef}
            onKeyDown={onKeyDown}
            onFocus={() => setFocus('group')}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
            }}
          >
            {rows.map(({ group, depth, hasChildren, open }) => {
              const id = group.id
              const selected = highlightSelection && selectedIds.has(id)
              const isRoot = depth === 0
              const expired = group.expired
              const dropHere = drop?.id === id ? ` drop-${drop.place}` : ''
              return (
                <div
                  key={id}
                  role="treeitem"
                  aria-selected={selected}
                  aria-expanded={hasChildren ? open : undefined}
                  className={`tree-row${selected ? ' selected' : ''}${group.recycleBin ? ' recycle-bin' : ''}${expired ? ' expired' : ''}${dropHere}`}
                  style={{ paddingLeft: 6 + depth * 16, ['--indent' as string]: `${6 + depth * 16}px` }}
                  draggable={!isRoot && !group.recycleBin}
                  onDragStart={(e) => startDrag(e, 'group', id)}
                  onDragOver={(e) => onDragOver(e, group)}
                  onDrop={(e) => onDrop(e, group)}
                  onClick={(e) => {
                    if (highlightSelection && e.shiftKey) select('group', extendTo(selectionOf('group'), id, shown))
                    else if (highlightSelection && modKey(e)) select('group', toggle(selectionOf('group'), id, shown))
                    else selectGroup(id)
                    listRef.current?.focus()
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    listRef.current?.focus()
                    groupContextMenu(id)
                  }}
                >
                  <span
                    className={`disclosure${hasChildren ? '' : ' empty'}${open ? ' open' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (hasChildren) toggleExpanded(id)
                    }}
                  >
                    {hasChildren && <Glyph name="chevron" size={11} />}
                  </span>
                  <ItemIcon icons={icons} n={group.recycleBin ? 43 : group.icon} custom={group.customIcon} />
                  <span className="tree-label">{group.name || t('untitled')}</span>
                  {group.shared && (
                    <span className="passkey-mark share-mark" title={t('share.mark')}>
                      <Glyph name="share" size={12} />
                    </span>
                  )}
                  {group.entries > 0 && <span className="badge">{group.entries}</span>}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
