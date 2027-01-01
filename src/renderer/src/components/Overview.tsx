import { formatAgo, t } from '@shared/i18n'
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { ContextMenuItem } from '@shared/api'
import { ATTENTION, type Attention, type EntryRow, type OverviewView } from '@shared/engine'
import { copyField, copyTotp, fileName, runSearch, showInGroup, useStore } from '../store'
import { useCustomIcons, useVault } from '../vaultLink'
import { T } from '../i18n'
import { dismissHint, hasBackground, useBackgrounds } from '../background'
import { Backdrop, useBackground } from './Background'
import { Glyph, ItemIcon, type GlyphName } from './Icons'

/** What needs attention: each one's icon, its name, and with a number. */
const LOOK: Record<Attention, { icon: GlyphName; name: 'sidebar.expired' | 'sidebar.weak' | 'overview.expiringName' | 'overview.shareName'; text: 'overview.expired' | 'overview.expiring' | 'overview.weak' | 'overview.share' }> = {
  'is:expired': { icon: 'warning', name: 'sidebar.expired', text: 'overview.expired' },
  'is:expiring': { icon: 'calendar', name: 'overview.expiringName', text: 'overview.expiring' },
  'is:weak': { icon: 'lock-open', name: 'sidebar.weak', text: 'overview.weak' },
  'has:expired-share': { icon: 'share', name: 'overview.shareName', text: 'overview.share' }
}
const nameOf = (a: Attention): string => t(LOOK[a].name)

const HIDDEN_KEY = 'keestore.overviewHidden'

/** What the user hid: a choice of this computer, for every database, as for the predefined searches. */
function loadHidden(): Attention[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]') as unknown
    return Array.isArray(v) ? ATTENTION.filter((a) => v.includes(a)) : []
  } catch {
    return []
  }
}

/** Changes every minute while `on`: what is shown depends on the time. */
export function useMinute(on = true): number {
  const [minute, setMinute] = useState(0)
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setMinute((n) => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [on])
  return minute
}

/**
 * The entries used last, in an order that holds while the user is on the page: a card doesn't move from under the
 * pointer because its username was just copied. It follows once the window is left.
 */
function useSettledUsed(): ReturnType<typeof useStore.getState>['used'] {
  const used = useStore((s) => s.used)
  const [settled, setSettled] = useState(used)
  useEffect(() => {
    // Cleared, or read after the page was drawn: at once.
    if (!document.hasFocus() || !used.length) setSettled(used)
    else setSettled((old) => (old.length ? old : used))
    const left = (): void => setSettled(useStore.getState().used)
    window.addEventListener('blur', left)
    return () => window.removeEventListener('blur', left)
  }, [used])
  return settled
}

/** Copies from an entry without opening it; `tabIndex` -1 in the list, where the arrows go from row to row. */
export function CopyActions({ row, tabIndex }: { row: EntryRow; tabIndex?: number }): ReactNode {
  const action = (icon: GlyphName, title: string, run: () => void): ReactNode => (
    <button className="icon-button" title={title} aria-label={title} tabIndex={tabIndex} onClick={run}>
      <Glyph name={icon} size={14} />
    </button>
  )
  return (
    <>
      {row.userName && action('user', t('menu.copyUsername'), () => void copyField('UserName', row.id))}
      {row.hasPassword && action('key', t('menu.copyPassword'), () => void copyField('Password', row.id))}
      {row.hasTotp && action('recent', t('menu.copyTotp'), () => void copyTotp(row.id))}
    </>
  )
}

function Card({ row, when, icons }: { row: EntryRow; when: number; icons: ReturnType<typeof useCustomIcons> }): ReactNode {
  const title = row.title || t('untitled')
  return (
    <div className={`overview-card${row.expired ? ' expired' : ''}`}>
      {/* Covers the card: a click anywhere but on the buttons shows the entry. */}
      <button className="overview-open" title={title} onClick={() => void showInGroup(row.id)}>
        <ItemIcon icons={icons} n={row.icon} custom={row.customIcon} size={24} />
        <span className="overview-text">
          <strong>{title}</strong>
          <span>{row.userName}</span>
          <small>{[formatAgo(when), row.groupPath].filter(Boolean).join(' · ')}</small>
        </span>
      </button>
      <span className="overview-actions">
        <CopyActions row={row} />
      </span>
    </div>
  )
}

/** The page shown after the first unlock (CR-096): what needs attention, and the entries used last. */
export function Overview(): ReactNode {
  const docId = useStore((s) => s.docId)
  const filePath = useStore((s) => s.filePath)
  const remember = useStore((s) => s.settings.rememberUsed)
  const used = useSettledUsed()
  const icons = useCustomIcons()
  const minute = useMinute()
  const background = useBackground()
  const hint = useBackgrounds((s) => s.hint && filePath !== null && !hasBackground(s.kept, filePath))
  const [hidden, setHidden] = useState(loadHidden)
  const asked = useVault<OverviewView>(docId ? { action: 'overview', doc: docId, used: used.map((u) => u.id) } : null, minute)
  // The list asked about changes with each use: the page stays meanwhile.
  const last = useRef<{ doc: string; view: OverviewView } | null>(null)
  if (asked && docId) last.current = { doc: docId, view: asked }
  const view = asked ?? (last.current?.doc === docId ? last.current.view : undefined)
  if (!view) return <div className="overview" />

  const toggle = (a: Attention): void => {
    const next = ATTENTION.filter((x) => (x === a ? !hidden.includes(a) : hidden.includes(x)))
    setHidden(next)
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next))
    } catch {
      /* layout preference only */
    }
  }
  const customize = (): void => useStore.setState({ modal: { type: 'overview-background' } })
  /** On one of them: hide it. Anywhere on the page: which ones show. */
  const menu = async (e: MouseEvent, on?: Attention): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    const items: ContextMenuItem[] = [
      ...(on ? ([{ id: on, label: t('sidebar.hideSearch', { name: nameOf(on) }) }, { type: 'separator' }] as ContextMenuItem[]) : []),
      { label: t('overview.attention'), submenu: ATTENTION.map((a) => ({ id: a, label: nameOf(a), checked: !hidden.includes(a) })) },
      ...(on ? [] : ([{ type: 'separator' }, { id: 'background', label: t('background.menu') }] as ContextMenuItem[]))
    ]
    const choice = await window.keestore.showContextMenu(items)
    if (choice === 'background') return customize()
    const chosen = ATTENTION.find((a) => a === choice)
    if (chosen) toggle(chosen)
  }

  const attention = ATTENTION.filter((a) => view.attention[a] > 0 && !hidden.includes(a))
  const times = new Map(used.map((u) => [u.id, u.at]))
  return (
    <div className={`overview${background.pattern === 'none' ? '' : ' decorated'}`} onContextMenu={(e) => void menu(e)}>
      <Backdrop background={background} />
      <header>
        <div className="overview-title">
          <h1 title={view.name || fileName(filePath)}>{view.name || fileName(filePath)}</h1>
          {hint && (
            <span className="background-hint">
              <button className="link-button" onClick={customize}>
                {t('background.customize')}
              </button>
              <button className="icon-button" title={t('background.dismiss')} aria-label={t('background.dismiss')} onClick={dismissHint}>
                <Glyph name="close" size={12} />
              </button>
            </span>
          )}
        </div>
        {view.description && <p title={view.description}>{view.description}</p>}
      </header>
      <div className="overview-page">
        {attention.length > 0 && (
          <section>
            <h2>{t('overview.attention')}</h2>
            <div className="overview-attention">
              {attention.map((a) => (
                <button key={a} className={`attention-item ${a.slice(a.indexOf(':') + 1)}`} onClick={() => runSearch(a)} onContextMenu={(e) => void menu(e, a)}>
                  <Glyph name={LOOK[a].icon} size={14} />
                  <span>
                    <T k={LOOK[a].text} n={view.attention[a]} v={{ n: <strong>{view.attention[a]}</strong> }} />
                  </span>
                  <Glyph name="chevron" size={10} />
                </button>
              ))}
            </div>
          </section>
        )}
        <section>
          <div className="overview-heading">
            <h2>{t('overview.used')}</h2>
            {used.length > 0 && (
              <button className="link-button" onClick={() => useStore.setState({ modal: { type: 'clear-used', settings: false } })}>
                {t('overview.clear')}
              </button>
            )}
          </div>
          {view.used.length > 0 ? (
            <div className="overview-cards">
              {view.used.map((row) => (
                <Card key={row.id} row={row} when={times.get(row.id) ?? row.modified} icons={icons} />
              ))}
            </div>
          ) : (
            <p className="hint">{t(remember ? 'overview.none' : 'overview.off')}</p>
          )}
        </section>
        {view.changed.length > 0 ? (
          <section>
            <h2>{t('overview.changed')}</h2>
            <div className="overview-cards">
              {view.changed.map((row) => (
                <Card key={row.id} row={row} when={row.modified} icons={icons} />
              ))}
            </div>
          </section>
        ) : (
          !view.used.length && <p className="hint">{t('overview.empty')}</p>
        )}
      </div>
    </div>
  )
}
