import { t } from '@shared/i18n'
import { useEffect, useMemo, useRef, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import { groupContextMenu, moveItems, pruneSelection, select, selectGroup, selectionOf, setFocus, toggleExpanded, useStore } from '../store'
import { extendBy, extendTo, selectAll, toggle, type Rows } from '../selection'
import { Glyph, ItemIcon } from './Icons'
import { SearchesAndTags } from './SearchesAndTags'

interface Row {
  group: K.Group
  depth: number
  hasChildren: boolean
  open: boolean
}

export const DRAG_TYPE = 'application/x-keestore-item'

const isMac = window.keestore.platform === 'darwin'

/** Cmd on macOS, Ctrl elsewhere. */
export const modKey = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => (isMac ? e.metaKey : e.ctrlKey)

/** Drags the row, or the whole selection when the row is part of one. */
export function startDrag(e: DragEvent, kind: 'entry' | 'group', id: string): void {
  const { ids } = selectionOf(kind)
  const dragged = ids.includes(id) ? ids : [id]
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind, ids: dragged }))
  if (dragged.length < 2) return
  const label = document.createElement('div')
  label.className = 'drag-count'
  label.textContent = t(kind === 'entry' ? 'count.entries' : 'count.groups', { n: dragged.length })
  document.body.append(label)
  e.dataTransfer.setDragImage(label, -12, -4)
  // The browser has drawn it by then.
  setTimeout(() => label.remove())
}

function flatten(root: K.Group, expanded: Set<string>, bin: K.Group | undefined): Row[] {
  const rows: Row[] = []
  const walk = (g: K.Group, depth: number): void => {
    const open = expanded.has(g.uuid.id)
    rows.push({ group: g, depth, hasChildren: g.groups.length > 0, open })
    if (!open) return
    // The recycle bin always goes last, as in MacPass.
    const children = bin ? [...g.groups.filter((c) => c !== bin), ...g.groups.filter((c) => c === bin)] : g.groups
    children.forEach((c) => walk(c, depth + 1))
  }
  walk(root, 0)
  return rows
}

export function GroupTree(): ReactNode {
  const { db, rev, expanded, selectedGroupId, multi, focus, search, searchOptions } = useStore()
  const listRef = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => (db ? flatten(db.getDefaultGroup(), expanded, K.recycleBin(db)) : []), [db, rev, expanded])
  const bin = db ? K.recycleBin(db) : undefined
  // The root and the bin are never part of a multiple selection.
  const shown = useMemo<Rows>(() => {
    const special = new Set([db?.getDefaultGroup().uuid.id, bin?.uuid.id])
    return { all: rows.map((r) => r.group.uuid.id), allowed: (id) => !special.has(id) }
  }, [rows, db, bin])
  useEffect(() => pruneSelection('group', shown), [shown, multi])
  if (!db) return null
  const selectedIndex = rows.findIndex((r) => r.group.uuid.id === selectedGroupId)
  // Search results span the whole database, unless they are limited to the selected group.
  const highlightSelection = !search.trim() || searchOptions.groupOnly

  const selectedIds = multi?.kind === 'group' ? new Set(multi.ids) : new Set([selectedGroupId])

  const onKeyDown = (e: KeyboardEvent): void => {
    if (highlightSelection && e.shiftKey && !e.altKey && !modKey(e) && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      return select('group', extendBy(selectionOf('group'), e.key === 'ArrowDown' ? 1 : -1, shown))
    }
    if (highlightSelection && modKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      // Not what is in the bin: deleting the selection would delete it for good.
      const inBin = new Set(rows.filter((r) => K.isInside(r.group, bin)).map((r) => r.group.uuid.id))
      return select('group', selectAll({ all: shown.all, allowed: (id) => shown.allowed(id) && !inBin.has(id) }))
    }
    const row = rows[selectedIndex]
    if (!row) return
    const go = (i: number): void => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))]
      if (r) selectGroup(r.group.uuid.id)
    }
    switch (e.key) {
      case 'ArrowDown':
        go(selectedIndex + 1)
        break
      case 'ArrowUp':
        go(selectedIndex - 1)
        break
      case 'ArrowRight':
        if (row.hasChildren && !row.open) toggleExpanded(row.group.uuid.id, true)
        else if (row.hasChildren) go(selectedIndex + 1)
        break
      case 'ArrowLeft':
        if (row.open && row.hasChildren) toggleExpanded(row.group.uuid.id, false)
        else if (row.group.parentGroup) selectGroup(row.group.parentGroup.uuid.id)
        break
      default:
        return
    }
    e.preventDefault()
  }

  const onDrop = (e: DragEvent, target: K.Group): void => {
    const raw = e.dataTransfer.getData(DRAG_TYPE)
    if (!raw) return
    e.preventDefault()
    const { kind, ids } = JSON.parse(raw) as { kind: 'entry' | 'group'; ids: string[] }
    moveItems(kind, ids, target.uuid.id)
  }

  return (
    <div className={`sidebar${focus === 'group' ? ' has-focus' : ''}`}>
      <div className="sidebar-scroll">
        <SearchesAndTags />
        <div className="sidebar-header">{db.meta.name || t('database')}</div>
        <div className="tree" role="tree" aria-multiselectable tabIndex={0} ref={listRef} onKeyDown={onKeyDown} onFocus={() => setFocus('group')}>
          {rows.map(({ group, depth, hasChildren, open }) => {
            const id = group.uuid.id
            const selected = highlightSelection && selectedIds.has(id)
            const isRoot = depth === 0
            const expired = K.isExpired(group)
            return (
              <div
                key={id}
                role="treeitem"
                aria-selected={selected}
                aria-expanded={hasChildren ? open : undefined}
                className={`tree-row${selected ? ' selected' : ''}${group === bin ? ' recycle-bin' : ''}${expired ? ' expired' : ''}`}
                style={{ paddingLeft: 6 + depth * 16 }}
                draggable={!isRoot && group !== bin}
                onDragStart={(e) => startDrag(e, 'group', id)}
                onDragOver={(e) => e.dataTransfer.types.includes(DRAG_TYPE) && e.preventDefault()}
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
                <ItemIcon db={db} n={group === bin ? 43 : (group.icon ?? 48)} custom={group.customIcon?.id} />
                <span className="tree-label">{group.name || t('untitled')}</span>
                {group.entries.length > 0 && <span className="badge">{group.entries.length}</span>}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
