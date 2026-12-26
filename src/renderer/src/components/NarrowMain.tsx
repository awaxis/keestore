/**
 * CR-085: the main view on a phone (the share viewer in a browser under 700 px), one pane at a time: the entries,
 * with the groups as a picker and the search above them; an entry tapped is shown full screen, with Back (the
 * browser's Back too). The desktop app never shows it.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { EngineRequest, EntryRow, GroupView } from '@shared/engine'
import { selectEntry, selectGroup, useStore } from '../store'
import { useCustomIcons, useVault } from '../vaultLink'
import { Glyph, ItemIcon } from './Icons'
import { Inspector } from './Inspector'
import { SearchBox } from './SearchBox'

/** The groups in tree order, each with its depth. */
export function groupOptions(groups: readonly GroupView[]): { group: GroupView; depth: number }[] {
  const children = new Map<string | null, GroupView[]>()
  for (const g of groups) children.set(g.parent, [...(children.get(g.parent) ?? []), g])
  const ids = new Set(groups.map((g) => g.id))
  const out: { group: GroupView; depth: number }[] = []
  const walk = (parent: string | null, depth: number): void => {
    for (const g of children.get(parent) ?? []) {
      out.push({ group: g, depth })
      walk(g.id, depth + 1)
    }
  }
  // The roots: groups whose parent isn't listed.
  for (const g of groups) if (g.parent === null || !ids.has(g.parent)) (out.push({ group: g, depth: 0 }), walk(g.id, 1))
  return out
}

export function NarrowMain(): ReactNode {
  const { docId, selectedGroupId, selectedEntryId, focus, search, searchOptions } = useStore()
  const [open, setOpen] = useState(false)
  const icons = useCustomIcons()
  const groups = useVault<GroupView[]>(docId ? { action: 'groups', doc: docId } : null)
  const options = useMemo(() => (groups ? groupOptions(groups) : []), [groups])
  const searching = !!search.trim()
  const request: EngineRequest | null = !docId
    ? null
    : searching
      ? { action: 'entries', doc: docId, group: selectedGroupId, query: search, options: { ...searchOptions } }
      : selectedGroupId
        ? { action: 'entries', doc: docId, group: selectedGroupId, query: '', options: {} }
        : null
  const listed = useVault<EntryRow[]>(request)
  const entries = useMemo(() => [...(listed ?? [])].sort((a, b) => a.title.localeCompare(b.title)), [listed])

  // The entry shown is a step in the browser's history: its Back returns to the list.
  useEffect(() => {
    if (!open) return
    history.pushState({ keestoreEntry: true }, '')
    const back = (): void => setOpen(false)
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [open])

  if (open && selectedEntryId && focus === 'entry') {
    return (
      <div className="narrow narrow-entry">
        <div className="narrow-head">
          <button type="button" className="button narrow-back" onClick={() => history.back()}>
            <Glyph name="chevron" size={12} />
            {t('list.back')}
          </button>
        </div>
        <div className="narrow-body">
          <Inspector />
        </div>
      </div>
    )
  }
  return (
    <div className="narrow narrow-list">
      <div className="narrow-head">
        <select className="narrow-groups" aria-label={t('list.group')} value={selectedGroupId ?? ''} onChange={(e) => selectGroup(e.target.value)}>
          {options.map(({ group: g, depth }) => (
            <option key={g.id} value={g.id}>
              {`${'\u00a0\u00a0\u00a0'.repeat(depth)}${g.name || t('untitled')} (${g.entries})`}
            </option>
          ))}
        </select>
        <SearchBox />
      </div>
      <ul className="narrow-entries">
        {entries.map((e) => (
          <li key={e.id}>
            <button
              type="button"
              className="narrow-entry-row"
              onClick={() => {
                selectEntry(e.id)
                setOpen(true)
              }}
            >
              <ItemIcon icons={icons} n={e.icon} custom={e.customIcon} size={22} />
              <span className="narrow-entry-text">
                <strong>{e.title || t('untitled')}</strong>
                {(e.userName || searching) && <span className="hint">{[e.userName, searching ? e.groupPath : ''].filter(Boolean).join(' · ')}</span>}
              </span>
              <Glyph name="chevron" size={12} />
            </button>
          </li>
        ))}
      </ul>
      {listed && !entries.length && <p className="hint narrow-empty">{searching ? t('list.noMatch') : t('list.empty')}</p>}
    </div>
  )
}
