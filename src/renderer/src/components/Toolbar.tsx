import { t } from '@shared/i18n'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { EntryMenuFacts, GroupView } from '@shared/engine'
import type { MenuAt } from '@shared/api'
import type { ToolbarItem } from '@shared/toolbar'
import {
  actionsMenu,
  addEntry,
  addGroup,
  addMenu,
  autoType,
  autoTypeMenu,
  beginEdit,
  copyField,
  copyMenu,
  fileName,
  guard,
  lock,
  requestDelete,
  save,
  shareItems,
  showSearch,
  toolbarContextMenu,
  useStore
} from '../store'
import { useVault } from '../vaultLink'
import { inspected } from '../selection'
import { SAVING_MIN_SHOWN, saveButtonState, type SaveButton } from '../unsaved'
import { Glyph, type GlyphName } from './Icons'
import { SearchBox } from './SearchBox'
import { useRecent } from '../recentPasswords'

export function ToolButton(props: { icon: GlyphName; label: string; title: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean; active?: boolean; menu?: boolean; dot?: boolean }): ReactNode {
  return (
    <button
      className={`tool-button${props.active ? ' active' : ''}`}
      title={props.title}
      aria-label={props.label}
      onClick={props.onClick}
      disabled={props.disabled}
      aria-haspopup={props.menu ? 'menu' : undefined}
      onMouseDown={(e) => e.preventDefault() /* keep keyboard focus where it was */}
    >
      <span className="tool-icon">
        <Glyph name={props.icon} />
        {props.dot && <span className="tool-dot" />}
      </span>
      <span className="tool-label">{props.label}</span>
    </button>
  )
}

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

/** The state, holding "Saving…" long enough to be read when a save is quick (CR-041). */
export function useShownState(state: SaveButton): SaveButton {
  const [shown, setShown] = useState(state)
  const since = useRef(0)
  useEffect(() => {
    if (state === shown) return
    const apply = (): void => {
      if (state === 'saving') since.current = Date.now()
      setShown(state)
    }
    const left = shown === 'saving' ? SAVING_MIN_SHOWN - (Date.now() - since.current) : 0
    if (left <= 0) return apply()
    const timer = setTimeout(apply, left)
    return () => clearTimeout(timer)
  }, [state, shown])
  return shown
}

const SAVE_LOOK: Record<Exclude<SaveButton, 'plain'>, { icon: GlyphName; label: () => string }> = {
  saved: { icon: 'saved', label: () => t('save.saved') },
  saving: { icon: 'saving', label: () => t('save.saving') },
  waiting: { icon: 'save', label: () => t('save') },
  failed: { icon: 'save-failed', label: () => t('save.notSaved') }
}

/** Save, which shows the auto-save state when auto-save is on (CR-041). */
function SaveToolButton(): ReactNode {
  const { view, dirty, saveError, filePath, draft, draftChanged } = useStore()
  const writing = useStore((s) => !!s.docId && s.writing.has(s.docId))
  const autoSave = useStore((s) => s.settings.autoSave)
  const state = useShownState(saveButtonState({ view, dirty, saveError, filePath, draft: !!draft, draftChanged, writing }, autoSave))
  const keys = `(${mod}S)`
  if (state === 'plain') return <ToolButton icon="save" label={t('save')} title={`${t('save')} ${keys}`} onClick={() => void save()} disabled={!dirty && !draft} />
  const tip =
    state === 'saved'
      ? t('save.savedTip')
      : state === 'saving'
        ? t('save.savingTip')
        : state === 'waiting'
          ? t('save.waitingTip')
          : t('save.failedTip', { file: fileName(filePath), error: saveError ?? '' })
  const look = SAVE_LOOK[state]
  return (
    <button
      className={`tool-button save-state save-${state}`}
      title={`${tip} ${keys}`}
      aria-label={look.label()}
      onClick={() => void save()}
      onMouseDown={(e) => e.preventDefault() /* keep keyboard focus where it was */}
    >
      <span className="tool-icon">
        <Glyph name={look.icon} />
      </span>
      {/* Every label in one cell, only one seen: the button keeps the width of the longest. */}
      <span className="tool-label save-labels">
        {(Object.keys(SAVE_LOOK) as (keyof typeof SAVE_LOOK)[]).map((k) => (
          <span key={k} aria-hidden={k !== state} className={k === state ? undefined : 'save-label-hidden'}>
            {SAVE_LOOK[k].label()}
          </span>
        ))}
      </span>
    </button>
  )
}
const mac = window.keestore.platform === 'darwin'
const shiftComma = mac ? '⇧⌘,' : 'Ctrl+Shift+,'
const shiftMod = mac ? '⇧⌘' : 'Ctrl+Shift+'
const altMod = mac ? '⌥⌘' : 'Ctrl+Alt+'

/** How an item looks (CR-071): its icon, its label under it, and its name in Customize Toolbar and the » menu. */
export const ITEM_LOOK: Record<ToolbarItem, { icon: GlyphName; label: () => string; name?: () => string }> = {
  add: { icon: 'add-entry', label: () => t('toolbar.add') },
  'add-entry': { icon: 'add-entry', label: () => t('toolbar.addEntry'), name: () => t('menu.addEntry') },
  'add-group': { icon: 'add-group', label: () => t('toolbar.addGroup'), name: () => t('menu.addGroup') },
  edit: { icon: 'edit', label: () => t('edit') },
  delete: { icon: 'delete', label: () => t('delete') },
  save: { icon: 'save', label: () => t('save') },
  actions: { icon: 'more', label: () => t('toolbar.actions') },
  copy: { icon: 'copy', label: () => t('toolbar.copy') },
  'copy-username': { icon: 'user', label: () => t('toolbar.username'), name: () => t('menu.copyUsername') },
  'copy-password': { icon: 'key', label: () => t('toolbar.password'), name: () => t('menu.copyPassword') },
  'copy-url': { icon: 'globe', label: () => t('toolbar.url'), name: () => t('menu.copyUrl') },
  'auto-type': { icon: 'keyboard', label: () => t('toolbar.autoType'), name: () => t('menu.autoType') },
  share: { icon: 'share', label: () => t('toolbar.share'), name: () => t('menu.share') },
  'search-bar': { icon: 'search', label: () => t('toolbar.searchBar') },
  search: { icon: 'search', label: () => t('toolbar.search') },
  generator: { icon: 'dice', label: () => t('toolbar.generator') },
  settings: { icon: 'gear', label: () => t('settings') },
  database: { icon: 'database', label: () => t('toolbar.database') },
  lock: { icon: 'lock', label: () => t('toolbar.lock') },
  spacer: { icon: 'spacer', label: () => t('toolbar.spacer') },
  separator: { icon: 'separator', label: () => t('toolbar.separator') }
}

export const itemName = (item: ToolbarItem): string => (ITEM_LOOK[item].name ?? ITEM_LOOK[item].label)()

/** The items that are buttons. */
type Button = Exclude<ToolbarItem, 'spacer' | 'separator' | 'search-bar'>

/** What a button does: `at`, under the button (or the » button), where its menu opens. */
interface ItemState {
  title: string
  disabled: boolean
  menu?: boolean
  dot?: boolean
  run: (at: MenuAt) => void
}

const under = (el: HTMLElement): MenuAt => {
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.bottom + 2 }
}

/** The items that can't go into the » menu: they have no button. */
const stays = (item: ToolbarItem): boolean => item === 'spacer' || item === 'separator' || item === 'search-bar'

/** What each button does and whether it can, for the active database and selection. */
function useItemStates(items: readonly ToolbarItem[]): Record<Button, ItemState> {
  const state = useStore()
  const { multi, selectedEntryId, db, docId, draft, readOnly, dirty } = state
  const notSaved = useRecent((s) => s.list.length)
  useStore((s) => s.rev) // the facts below change with the database
  const asksFacts = items.some((i) => i.startsWith('copy-') || i === 'auto-type')
  const single = !!db && !!docId && !!selectedEntryId && !multi
  const facts = useVault<EntryMenuFacts>(asksFacts && single ? { action: 'entryMenu', doc: docId!, ids: [selectedEntryId!], tag: null } : null)
  const one = single ? facts?.one : null
  // Edit, Delete and Share act on what the inspector shows.
  const target = db ? inspected(state) : null
  const several = !!target && target.ids.length > 1
  const groupId = target?.kind === 'group' && !several ? target.ids[0] : null
  const groups = useVault<GroupView[]>(docId && groupId ? { action: 'groups', doc: docId } : null)
  const inBin = !!groupId && !!groups?.find((g) => g.id === groupId)?.inRecycleBin
  const cantAdd = readOnly || !db
  return {
    add: { title: t('toolbar.addTip'), disabled: cantAdd, menu: true, run: (at) => addMenu(at) },
    'add-entry': { title: `${t('menu.addEntry')} (${mod}N)`, disabled: cantAdd, run: addEntry },
    'add-group': { title: `${t('menu.addGroup')} (${altMod}N)`, disabled: cantAdd, run: addGroup },
    edit: { title: `${t('edit')} (${mod}E)`, disabled: !target || several || !!draft || readOnly, run: () => void beginEdit() },
    delete: { title: t('delete'), disabled: !target || (!!groupId && groupId === db?.root) || !!draft || readOnly, run: () => requestDelete(true) },
    save: { title: `${t('save')} (${mod}S)`, disabled: !dirty && !draft, run: () => void save() },
    actions: { title: t('toolbar.actionsTip'), disabled: !db, menu: true, run: (at) => actionsMenu(at) },
    copy: { title: t('toolbar.copyTip'), disabled: !single, menu: true, run: (at) => copyMenu(at) },
    'copy-username': { title: `${t('menu.copyUsername')} (${mod}B)`, disabled: !one?.userName, run: () => void copyField('UserName') },
    'copy-password': { title: `${t('menu.copyPassword')} (${shiftMod}C)`, disabled: !one?.password, run: () => void copyField('Password') },
    'copy-url': { title: `${t('menu.copyUrl')} (${mod}U)`, disabled: !one?.url, run: () => void copyField('URL') },
    'auto-type': { title: `${t('menu.autoType')} (${shiftMod}V)`, disabled: !one?.autoType, run: () => autoType() },
    share: { title: t('menu.share'), disabled: !target || readOnly || inBin || (several && target.kind === 'group'), run: () => shareItems() },
    search: { title: `${t('menu.find')} (${mod}F)`, disabled: !db, run: showSearch },
    generator: {
      title: notSaved ? t('toolbar.generatorNotSaved', { n: notSaved }) : `${t('toolbar.generatorTip')} (${mod}G)`,
      disabled: false,
      dot: notSaved > 0,
      run: () => useStore.setState({ modal: { type: 'generator' } })
    },
    settings: { title: `${t('settings')} (${mod},)`, disabled: false, run: () => useStore.setState({ modal: { type: 'preferences' } }) },
    database: { title: `${t('db.title')} (${shiftComma})`, disabled: !db, run: () => guard(() => useStore.setState({ modal: { type: 'database-settings' } })) },
    lock: { title: `${t('toolbar.lock')} (${mod}L)`, disabled: false, run: lock }
  }
}

/** Auto-Type: a click types the entry's sequence; the arrow beside offers the variants (CR-071). */
function AutoTypeButton({ state }: { state: ItemState }): ReactNode {
  return (
    <div className="tool-split">
      <ToolButton icon="keyboard" label={ITEM_LOOK['auto-type'].label()} title={state.title} disabled={state.disabled} onClick={(e) => state.run(under(e.currentTarget))} />
      <button
        className="tool-split-arrow"
        title={t('toolbar.autoTypeMenu')}
        aria-label={t('toolbar.autoTypeMenu')}
        aria-haspopup="menu"
        disabled={state.disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => autoTypeMenu(under(e.currentTarget.parentElement!))}
      >
        <Glyph name="chevron-down" size={10} />
      </button>
    </div>
  )
}

/** The labels dropped first, then the last buttons moved into the » menu, while the items don't fit (CR-071). */
interface Fit {
  compact: boolean
  hidden: number
}
const ROOMY: Fit = { compact: false, hidden: 0 }

export function Toolbar(): ReactNode {
  const settings = useStore((s) => s.settings)
  const items = settings.toolbarItems
  const states = useItemStates(items)
  const bar = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<Fit>(ROOMY)
  const movable = items.map((item, i) => (stays(item) ? -1 : i)).filter((i) => i >= 0)
  const hidden = new Set(fit.hidden ? movable.slice(-fit.hidden) : [])
  const shape = `${items.join(',')}|${settings.toolbarStyle}|${settings.language}`

  // Measured again from roomy whenever the width or the items change.
  useEffect(() => setFit(ROOMY), [shape])
  useEffect(() => {
    const el = bar.current
    if (!el) return
    let width = el.clientWidth
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return // dropping the labels changes only the height
      width = el.clientWidth
      setFit(ROOMY)
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [settings.toolbarStyle])
  useLayoutEffect(() => {
    const el = bar.current
    if (!el) return
    const room = el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)
    const over = Array.from(el.children).some((c) => c.getBoundingClientRect().right > room + 0.5)
    if (!over) return
    if (!fit.compact && settings.toolbarStyle === 'icons-text') setFit({ compact: true, hidden: 0 })
    else if (fit.hidden < movable.length) setFit({ compact: true, hidden: fit.hidden + 1 })
  })

  if (settings.toolbarStyle === 'hidden') return null

  const button = (item: Button): ReactNode => {
    if (item === 'save') return <SaveToolButton />
    const state = states[item]
    if (item === 'auto-type') return <AutoTypeButton state={state} />
    const look = ITEM_LOOK[item]
    return <ToolButton icon={look.icon} label={look.label()} title={state.title} disabled={state.disabled} menu={state.menu} dot={state.dot} onClick={(e) => state.run(under(e.currentTarget))} />
  }

  const moreMenu = async (el: HTMLElement): Promise<void> => {
    const at = under(el)
    const list = [...hidden].map((i) => items[i] as Button)
    const id = await window.keestore.showContextMenu(
      list.map((item) => ({ id: item, label: itemName(item) + (states[item].menu || item === 'auto-type' ? '…' : ''), enabled: !states[item].disabled })),
      at
    )
    const item = list.find((i) => i === id)
    if (item === 'auto-type') autoTypeMenu(at)
    else if (item) states[item].run(at)
  }

  // Buttons side by side make a group; a spacer, or the search bar, between groups.
  const parts: ReactNode[] = []
  let group: ReactNode[] = []
  const endGroup = (): void => {
    if (group.length) parts.push(<div className="toolbar-group" key={`g${parts.length}`}>{group}</div>)
    group = []
  }
  // Separators among the buttons moved into the » menu go with them.
  const hiddenFrom = hidden.size ? Math.min(...hidden) : Infinity
  items.forEach((item, i) => {
    if (hidden.has(i) || (item === 'separator' && i > hiddenFrom)) return
    if (item === 'separator') {
      endGroup()
      parts.push(<span className="toolbar-separator" key={`l${i}`} role="separator" aria-orientation="vertical" />)
    } else if (item === 'spacer') {
      endGroup()
      parts.push(<span className="toolbar-spacer" key={`s${i}`} />)
    } else if (item === 'search-bar') {
      endGroup()
      parts.push(<SearchBox inToolbar key="search" />)
    } else group.push(<Fragment key={item}>{button(item)}</Fragment>)
  })
  if (hidden.size) group.push(<ToolButton key="more" icon="more-items" label={t('toolbar.more')} title={t('toolbar.moreTip')} menu onClick={(e) => void moreMenu(e.currentTarget)} />)
  endGroup()

  const style = fit.compact ? 'icons' : settings.toolbarStyle
  return (
    <div
      ref={bar}
      className={`toolbar toolbar-${settings.toolbarPosition} toolbar-${style}`}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('input, .search-panel')) return
        e.preventDefault()
        toolbarContextMenu()
      }}
    >
      {parts}
    </div>
  )
}
