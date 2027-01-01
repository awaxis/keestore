import { isShareLocation } from '@shared/share'
import { t } from '@shared/i18n'
import { useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import type { ContextMenuItem } from '@shared/api'
import type { SidebarView } from '@shared/engine'
import * as Q from '../kdbx/search'
import {
  askRemoveTagEverywhere,
  clearRecentSearches,
  dropOnTag,
  recentSearches,
  removeRecentSearch,
  runCondition,
  runSearch,
  syncDocumentState,
  togglePinnedSearch,
  useStore
} from '../store'
import { readPredefined, SECTIONS_KEY, shownConditions, toggleAll, toggleCondition, type PredefinedChoice } from '../predefined'
import { useExpired } from '../useExpired'
import { useVault } from '../vaultLink'
import { Glyph, type GlyphName } from './Icons'
import { DRAG_TYPE, GROUPS_TYPE } from './GroupTree'

const RECENT_SHOWN = 10

/** Whether a part is collapsed. 'section' is no longer used (CR-033); the predefined searches: see predefined.ts. */
type Part = 'section' | 'searches' | 'tags'

const PREDEFINED: [Q.PredefinedCondition, GlyphName, 'sidebar.expired' | 'sidebar.weak' | 'sidebar.totp' | 'sidebar.ssh' | 'sidebar.passkey' | 'sidebar.share'][] = [
  ['is:expired', 'warning', 'sidebar.expired'],
  ['is:weak', 'lock', 'sidebar.weak'],
  ['has:totp', 'recent', 'sidebar.totp'],
  ['has:ssh', 'key', 'sidebar.ssh'],
  ['has:passkey', 'passkey', 'sidebar.passkey'],
  ['has:share', 'share', 'sidebar.share']
]

/** Not shown for a share opened from a link (CR-072): it holds no shares or passkeys, and is only read. */
const NOT_IN_SHARES: ReadonlySet<Q.PredefinedCondition> = new Set<Q.PredefinedCondition>(['has:share', 'has:passkey', 'has:ssh'])

function loadCollapsed(): Record<Part, boolean> {
  try {
    return { section: false, searches: false, tags: false, ...JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? '{}') }
  } catch {
    return { section: false, searches: false, tags: false }
  }
}

/** Entries dragged from the list can be dropped on a tag (CR-053); groups can't. Their ids are read at the drop only. */
const carriesEntries = (e: DragEvent): boolean => e.dataTransfer.types.includes(DRAG_TYPE) && !e.dataTransfer.types.includes(GROUPS_TYPE)

function droppedEntries(e: DragEvent): string[] {
  try {
    const { kind, ids } = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as { kind: string; ids: string[] }
    return kind === 'entry' && Array.isArray(ids) ? ids : []
  } catch {
    return []
  }
}

/** Drop handlers for a tag row or the Tags heading; `over` frames it while entries are above it. */
function useEntryDrop(onDrop: (ids: string[]) => void): { over: boolean; handlers: Record<string, (e: DragEvent) => void> } {
  const [over, setOver] = useState(false)
  return {
    over,
    handlers: {
      onDragOver: (e) => {
        if (!carriesEntries(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!over) setOver(true)
      },
      onDragLeave: () => setOver(false),
      onDrop: (e) => {
        setOver(false)
        if (!carriesEntries(e)) return
        e.preventDefault()
        onDrop(droppedEntries(e))
      }
    }
  }
}

function Disclosure({ open }: { open: boolean }): ReactNode {
  return (
    <span className={`disclosure${open ? ' open' : ''}`}>
      <Glyph name="chevron" size={11} />
    </span>
  )
}

function Row(props: {
  icon: GlyphName
  iconClass?: string
  label: string
  title?: string
  badge?: number
  active: boolean
  onClick: () => void
  onContextMenu: () => void
  action?: { icon: GlyphName; title: string; run: () => void; className?: string }
  /** Entries dropped on the row (tags only). */
  onDropEntries?: (ids: string[]) => void
}): ReactNode {
  const drop = useEntryDrop((ids) => props.onDropEntries?.(ids))
  return (
    <div
      className={`tree-row search-row${props.active ? ' selected' : ''}${drop.over ? ' drop-into' : ''}`}
      title={props.title ?? props.label}
      onClick={props.onClick}
      {...(props.onDropEntries ? drop.handlers : {})}
      onContextMenu={(e) => {
        e.preventDefault()
        props.onContextMenu()
      }}
    >
      <span className={`search-row-icon ${props.iconClass ?? ''}`}>
        <Glyph name={props.icon} size={13} />
      </span>
      <span className="tree-label">{props.label}</span>
      {props.badge !== undefined && <span className="badge">{props.badge}</span>}
      {props.action && (
        <button
          className={`row-action ${props.action.className ?? ''}`}
          title={props.action.title}
          aria-label={props.action.title}
          onClick={(e) => {
            e.stopPropagation()
            props.action!.run()
          }}
        >
          <Glyph name={props.action.icon} size={12} />
        </button>
      )}
    </div>
  )
}

async function menu(items: ContextMenuItem[], actions: Record<string, () => void>): Promise<void> {
  const choice = await window.keestore.showContextMenu(items)
  if (choice) actions[choice]?.()
}

/**
 * The top pane of the sidebar: predefined searches, pinned searches (stored in the database), the last ten other
 * searches (kept on this computer), and every tag. Clicking one runs that search.
 */
export function SearchesAndTags(): ReactNode {
  const { docId, search } = useStore()
  const held = useStore((s) => s.held)
  const isShare = useStore((s) => isShareLocation(s.filePath))
  const headingDrop = useEntryDrop((ids) => dropOnTag(ids, null))
  const expired = useExpired()
  useStore((s) => s.settings.recentSearches)
  const [collapsed, setCollapsedState] = useState(loadCollapsed)
  const [choice, setChoice] = useState(() => readPredefined(localStorage.getItem(SECTIONS_KEY)))
  const offered = PREDEFINED.filter(([c]) => !isShare || !NOT_IN_SHARES.has(c))
  const conditions = offered.map(([c]) => c)
  const shown = shownConditions(choice, conditions)
  // Asked again on every change of the databases, and as entries expire (the counts).
  const asked = useVault<SidebarView>(docId ? { action: 'sidebar', doc: docId, counts: shown.length > 0 } : null, expired)
  // Showing or hiding the predefined searches asks again: the pane stays meanwhile.
  const last = useRef<{ doc: string; view: SidebarView } | null>(null)
  if (asked && docId) last.current = { doc: docId, view: asked }
  const view = asked ?? (last.current?.doc === docId ? last.current.view : undefined)
  if (!view) return null
  const counts = view.counts as Record<Q.PredefinedCondition, number> | null

  const store = (sections: Record<Part, boolean>, { allHidden, hidden }: PredefinedChoice): void => {
    try {
      localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...sections, predefined: allHidden, hidden }))
    } catch {
      /* layout preference only */
    }
  }
  const toggle = (part: Part): void => {
    const next = { ...collapsed, [part]: !collapsed[part] }
    setCollapsedState(next)
    store(next, choice)
  }
  const choose = (next: PredefinedChoice): void => {
    setChoice(next)
    store(collapsed, next)
    // Hiding predefined searches hides them in the search panel too.
    syncDocumentState()
  }

  const current = search.trim()
  const pinned = view.pinned.map((p) => ({ ...p, options: Q.normalizeSearchOptions(p.options) }))
  const pinnedQueries = new Set(pinned.map((p) => p.query))
  const recent = recentSearches()
    .filter((q) => !pinnedQueries.has(q) && !shown.some((c) => c === q))
    .slice(0, RECENT_SHOWN)
  const tags = [...view.tags]
  // A tag just removed from its last entries stays while the list still shows them (CR-053).
  if (held?.tag && !tags.some((c) => c.tag.toLowerCase() === held.tag!.toLowerCase())) {
    tags.push({ tag: held.tag, count: 0 })
    tags.sort((a, b) => a.tag.localeCompare(b.tag))
  }

  const allItem: ContextMenuItem = { id: 'show', label: t('sidebar.predefined'), checked: shown.length > 0 }
  const show = (): void => choose(toggleAll(choice, conditions))
  /** On the heading: all of them together, and each one (CR-089). */
  const headingMenu = (e: MouseEvent): void => {
    e.preventDefault()
    void menu(
      [allItem, { type: 'separator' }, ...offered.map(([c, , label]) => ({ id: c, label: t(label), checked: shown.includes(c) }))],
      { show, ...Object.fromEntries(conditions.map((c) => [c, () => choose(toggleCondition(choice, c))])) }
    )
  }
  const rowMenu = (condition: Q.PredefinedCondition, name: string): void =>
    void menu([{ id: 'hide', label: t('sidebar.hideSearch', { name }) }, { type: 'separator' }, allItem], { show, hide: () => choose(toggleCondition(choice, condition)) })

  return (
    // Its title is the pane's fixed title (CR-033): only Searches and Tags collapse.
    <div className="sidebar-section">
      <button className="sidebar-subheader" onClick={() => toggle('searches')} onContextMenu={headingMenu} aria-expanded={!collapsed.searches}>
        <Disclosure open={!collapsed.searches} />
        {t('sidebar.searches')}
      </button>
      {!collapsed.searches && (
        <div className="search-rows">
          {!shown.length && pinned.length === 0 && recent.length === 0 && <div className="sidebar-empty">{t('sidebar.empty')}</div>}
          {counts &&
            offered.filter(([condition]) => shown.includes(condition)).map(([condition, icon, label]) => (
              <Row
                key={condition}
                icon={icon}
                iconClass={condition === 'is:expired' && counts[condition] ? 'attention' : undefined}
                label={t(label)}
                title={`${t(label)} (${condition})`}
                badge={counts[condition]}
                active={current === condition}
                onClick={() => runCondition(condition)}
                onContextMenu={() => rowMenu(condition, t(label))}
              />
            ))}
          {pinned.map((p) => (
            <Row
              key={`pin:${p.query}`}
              icon="pin"
              iconClass="pinned"
              label={p.name ?? p.query}
              title={p.name ? `${p.name} (${p.query})` : p.query}
              active={current === p.query}
              onClick={() => runSearch(p.query, p.options)}
              onContextMenu={() =>
                void menu(
                  [
                    { id: 'name', label: t('sidebar.nameSearch') },
                    { id: 'unpin', label: t('sidebar.unpinSearch') }
                  ],
                  { name: () => useStore.setState({ modal: { type: 'name-search', query: p.query } }), unpin: () => togglePinnedSearch(p.query) }
                )
              }
              action={{ icon: 'pin', title: t('sidebar.unpin'), className: 'pinned', run: () => togglePinnedSearch(p.query) }}
            />
          ))}
          {recent.map((q) => (
            <Row
              key={`recent:${q}`}
              icon="recent"
              label={q}
              active={current === q}
              onClick={() => runSearch(q)}
              onContextMenu={() =>
                void menu(
                  [
                    { id: 'pin', label: t('sidebar.pinSearch') },
                    { id: 'remove', label: t('sidebar.removeRecent') },
                    { type: 'separator' },
                    { id: 'clear', label: t('sidebar.clearRecent') }
                  ],
                  { pin: () => togglePinnedSearch(q), remove: () => removeRecentSearch(q), clear: clearRecentSearches }
                )
              }
              action={{ icon: 'pin', title: t('sidebar.pinTip'), run: () => togglePinnedSearch(q) }}
            />
          ))}
        </div>
      )}
      <button
        className={`sidebar-subheader${headingDrop.over ? ' drop-into' : ''}`}
        onClick={() => toggle('tags')}
        aria-expanded={!collapsed.tags}
        {...headingDrop.handlers}
      >
        <Disclosure open={!collapsed.tags} />
        {t('tags')}
      </button>
      {!collapsed.tags && (
        <div className="search-rows">
          {tags.length === 0 && <div className="sidebar-empty">{t('sidebar.noTags')}</div>}
          {tags.map(({ tag, count }) => {
            const query = Q.tagQuery(tag)
            return (
              <Row
                key={tag}
                icon="tag"
                label={tag}
                badge={count}
                active={current === query}
                onClick={() => runSearch(query)}
                onDropEntries={(ids) => dropOnTag(ids, tag)}
                onContextMenu={() =>
                  void menu(
                    [
                      { id: 'pin', label: pinnedQueries.has(query) ? t('sidebar.unpinSearch') : t('sidebar.pinSearch') },
                      { type: 'separator' },
                      { id: 'remove', label: t('sidebar.removeTagAll'), enabled: count > 0 }
                    ],
                    { pin: () => togglePinnedSearch(query), remove: () => askRemoveTagEverywhere(tag) }
                  )
                }
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
