import { t } from '@shared/i18n'
import { useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { ContextMenuItem } from '@shared/api'
import * as Q from '../kdbx/search'
import { clearRecentSearches, recentSearches, removeRecentSearch, runCondition, runSearch, togglePinnedSearch, useStore } from '../store'
import { useExpired } from '../useExpired'
import { Glyph, type GlyphName } from './Icons'

const RECENT_SHOWN = 10
const COLLAPSE_KEY = 'keestore.sidebarSections'

/** Whether a part is collapsed or, for the predefined searches, hidden. */
type Part = 'section' | 'searches' | 'tags' | 'predefined'

const PREDEFINED: [Q.Condition, GlyphName, 'sidebar.expired' | 'sidebar.weak' | 'sidebar.totp' | 'sidebar.ssh' | 'sidebar.passkey'][] = [
  ['is:expired', 'warning', 'sidebar.expired'],
  ['is:weak', 'lock', 'sidebar.weak'],
  ['has:totp', 'recent', 'sidebar.totp'],
  ['has:ssh', 'key', 'sidebar.ssh'],
  ['has:passkey', 'passkey', 'sidebar.passkey']
]

function loadCollapsed(): Record<Part, boolean> {
  try {
    return { section: false, searches: false, tags: false, predefined: false, ...JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '{}') }
  } catch {
    return { section: false, searches: false, tags: false, predefined: false }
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
}): ReactNode {
  return (
    <div
      className={`tree-row search-row${props.active ? ' selected' : ''}`}
      title={props.title ?? props.label}
      onClick={props.onClick}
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
 * The top of the sidebar: predefined searches, pinned searches (stored in the database), the last ten other
 * searches (kept on this computer), and every tag. Clicking one runs that search.
 */
export function SearchesAndTags(): ReactNode {
  const { db, search } = useStore()
  const rev = useStore((s) => s.rev)
  const expired = useExpired()
  useStore((s) => s.settings.recentSearches)
  const [collapsed, setCollapsedState] = useState(loadCollapsed)
  const hidden = collapsed.predefined
  const counts = useMemo(() => (db && !hidden ? Q.conditionCounts(db) : null), [db, rev, expired, hidden])
  if (!db) return null

  const toggle = (part: Part): void => {
    const next = { ...collapsed, [part]: !collapsed[part] }
    setCollapsedState(next)
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
    } catch {
      /* layout preference only */
    }
  }

  const current = search.trim()
  const pinned = Q.pinnedSearches(db)
  const pinnedQueries = new Set(pinned.map((p) => p.query))
  const recent = recentSearches()
    .filter((q) => !pinnedQueries.has(q) && (hidden || !PREDEFINED.some(([c]) => c === q)))
    .slice(0, RECENT_SHOWN)
  const tags = Q.allTags(db)

  const predefinedMenu = (e?: MouseEvent): void => {
    e?.preventDefault()
    void menu([{ id: 'show', label: t('sidebar.predefined'), checked: !hidden }], { show: () => toggle('predefined') })
  }

  return (
    <div className="sidebar-section">
      <button className="sidebar-section-header" onClick={() => toggle('section')} aria-expanded={!collapsed.section}>
        <Disclosure open={!collapsed.section} />
        {t('sidebar.title')}
      </button>
      {!collapsed.section && (
        <>
          <button className="sidebar-subheader" onClick={() => toggle('searches')} onContextMenu={predefinedMenu} aria-expanded={!collapsed.searches}>
            <Disclosure open={!collapsed.searches} />
            {t('sidebar.searches')}
          </button>
          {!collapsed.searches && (
            <div className="search-rows">
              {hidden && pinned.length === 0 && recent.length === 0 && <div className="sidebar-empty">{t('sidebar.empty')}</div>}
              {counts &&
                PREDEFINED.map(([condition, icon, label]) => (
                  <Row
                    key={condition}
                    icon={icon}
                    iconClass={condition === 'is:expired' && counts[condition] ? 'attention' : undefined}
                    label={t(label)}
                    title={`${t(label)} (${condition})`}
                    badge={counts[condition]}
                    active={current === condition}
                    onClick={() => runCondition(condition)}
                    onContextMenu={() => predefinedMenu()}
                  />
                ))}
              {pinned.map((p) => (
                <Row
                  key={`pin:${p.query}`}
                  icon="pin"
                  iconClass="pinned"
                  label={p.query}
                  active={current === p.query}
                  onClick={() => runSearch(p.query, p.options)}
                  onContextMenu={() => void menu([{ id: 'unpin', label: t('sidebar.unpinSearch') }], { unpin: () => togglePinnedSearch(p.query) })}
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
          <button className="sidebar-subheader" onClick={() => toggle('tags')} aria-expanded={!collapsed.tags}>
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
                    onContextMenu={() =>
                      void menu([{ id: 'pin', label: pinnedQueries.has(query) ? t('sidebar.unpinSearch') : t('sidebar.pinSearch') }], { pin: () => togglePinnedSearch(query) })
                    }
                  />
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
