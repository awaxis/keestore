import { t } from '@shared/i18n'
import { useMemo, useRef, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import { groupContextMenu, moveItem, selectGroup, setFocus, toggleExpanded, useStore } from '../store'
import { Glyph, ItemIcon } from './Icons'
import { SearchesAndTags } from './SearchesAndTags'

interface Row {
  group: K.Group
  depth: number
  hasChildren: boolean
  open: boolean
}

export const DRAG_TYPE = 'application/x-keestore-item'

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
  const { db, rev, expanded, selectedGroupId, focus, search, searchOptions } = useStore()
  const listRef = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => (db ? flatten(db.getDefaultGroup(), expanded, K.recycleBin(db)) : []), [db, rev, expanded])
  if (!db) return null
  const bin = K.recycleBin(db)
  const selectedIndex = rows.findIndex((r) => r.group.uuid.id === selectedGroupId)
  // Search results span the whole database, unless they are limited to the selected group.
  const highlightSelection = !search.trim() || searchOptions.groupOnly

  const onKeyDown = (e: KeyboardEvent): void => {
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
    const { kind, id } = JSON.parse(raw) as { kind: 'entry' | 'group'; id: string }
    moveItem(kind, id, target.uuid.id)
  }

  return (
    <div className={`sidebar${focus === 'group' ? ' has-focus' : ''}`}>
      <div className="sidebar-scroll">
        <SearchesAndTags />
        <div className="sidebar-header">{db.meta.name || t('database')}</div>
        <div className="tree" role="tree" tabIndex={0} ref={listRef} onKeyDown={onKeyDown} onFocus={() => setFocus('group')}>
          {rows.map(({ group, depth, hasChildren, open }) => {
            const id = group.uuid.id
            const selected = highlightSelection && id === selectedGroupId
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
                onDragStart={(e) => e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'group', id }))}
                onDragOver={(e) => e.dataTransfer.types.includes(DRAG_TYPE) && e.preventDefault()}
                onDrop={(e) => onDrop(e, group)}
                onClick={() => {
                  selectGroup(id)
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
