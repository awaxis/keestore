import { t } from '@shared/i18n'
import { HostedStatusText } from './HostedStatus'
import type { AccountState } from '@shared/account'
import { TITLE_BAR_HEIGHT } from '@shared/api'
import { avatarHue, initialsOf } from '@shared/avatar'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fileName, inspectorShown, showInspector, updateSettings, useStore } from '../store'
import { saveButtonState, type SaveButton } from '../unsaved'
import { useShownState } from './Toolbar'
import appIcon from '../assets/icon.png'
import { Glyph } from './Icons'

const api = window.keestore
const mac = api.platform === 'darwin'
/** Room for macOS's traffic lights, at the left of the bar. */
const TRAFFIC_LIGHTS = 78

/** A computed colour as #rrggbb, for the system's window buttons; null when it can't be read. */
function hex(color: string): string | null {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color)
  return m ? `#${m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : null
}

/**
 * The title bar KeeStore draws (CR-061): the window's title, the inspector button in its corner, and on Windows and
 * Linux the menus, which the system's own bar showed. The system keeps its window buttons: macOS's traffic lights at
 * the left, the others' at the right, over the bar. The bar moves the window, and a double-click zooms or maximizes it.
 */
export function TitleBar(): ReactNode {
  const title = useStore((s) => s.title)
  const language = useStore((s) => s.settings.language)
  const theme = useStore((s) => s.settings.theme)
  const [full, setFull] = useState(false)
  const bar = useRef<HTMLDivElement>(null)

  useEffect(() => api.onFullScreen(setFull), [])

  // Windows and Linux draw their buttons over the bar, in its colours.
  useLayoutEffect(() => {
    if (mac) return
    const send = (): void => {
      const style = bar.current && getComputedStyle(bar.current)
      const color = style && hex(style.backgroundColor)
      const symbol = style && hex(style.color)
      if (color && symbol) api.titleColors(color, symbol)
    }
    send()
    const dark = matchMedia('(prefers-color-scheme: dark)')
    dark.addEventListener('change', send)
    return () => dark.removeEventListener('change', send)
  }, [theme])

  return (
    <div ref={bar} className="title-bar" style={{ height: mac ? TITLE_BAR_HEIGHT.mac : TITLE_BAR_HEIGHT.other }}>
      {/* First: it spans the whole bar and moves the window, and a later element's region wins over an earlier one's.
          After the menus, Windows took them for part of the bar: they got no click and no hover. */}
      <div className="title-bar-title">{title}</div>
      {mac ? (
        <div className="title-bar-room" style={{ width: full ? 8 : TRAFFIC_LIGHTS }} />
      ) : (
        <>
          <img className="title-bar-icon" src={appIcon} alt="" draggable={false} />
          <MenuBar key={language} />
        </>
      )}
      <span className="title-bar-spacer" />
      <HostedStatusText />
      <SaveStatus />
      <AutoSaveSwitch />
      <InspectorButton />
      <AccountButton />
    </div>
  )
}

/**
 * The account this computer is signed in to (CR-092), last in the bar: nothing when signed out, nor while the database
 * shown is locked. With a dot when the service said it doesn't know this computer: Settings → Account offers Try Again.
 */
function AccountButton(): ReactNode {
  const open = useStore((s) => s.view === 'main')
  const [state, setState] = useState<AccountState | null>(null)
  useEffect(() => {
    let asked = 0
    const refresh = (): void => {
      const mine = ++asked
      void api.accountState().then((s) => mine === asked && setState(s))
    }
    refresh()
    const off = api.onAccountChanged(refresh)
    return () => {
      asked = -1
      off()
    }
  }, [])
  const refused = !state?.signedIn && !!state?.refused
  const who = state?.signedIn ? { email: state.email ?? '', name: state.name } : state?.refused
  if (!open || !state || !who) return null
  const label = who.name ? `${who.name} <${who.email}>` : who.email

  const settings = (): void => useStore.setState({ modal: { type: 'preferences', tab: 'account' } })
  const menu = async (el: HTMLElement): Promise<void> => {
    const r = el.getBoundingClientRect()
    const choice = await api.showContextMenu(
      [
        { id: 'who', label, enabled: false },
        { type: 'separator' },
        { id: 'settings', label: t('account.menuSettings') },
        { id: 'web', label: t('account.menuWeb') },
        { type: 'separator' },
        { id: 'sign-out', label: t('account.signOut') }
      ],
      { x: r.left, y: r.bottom + 2 }
    )
    if (choice === 'settings') settings()
    else if (choice === 'web') window.open(state.webUrl)
    else if (choice === 'sign-out') useStore.setState({ modal: { type: 'confirm-sign-out', email: who.email } })
  }
  return (
    <button
      className="title-bar-button title-bar-account"
      title={refused ? t('account.avatarRefused', { who: label }) : label}
      aria-label={t('account.avatar', { who: label })}
      aria-haspopup={refused ? 'dialog' : 'menu'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => (refused ? settings() : void menu(e.currentTarget))}
    >
      <span className="account-avatar" aria-hidden style={{ background: `hsl(${avatarHue(who.email)} 45% 42%)` }}>
        {initialsOf(who.name, who.email)}
      </span>
      {refused && <span className="account-avatar-dot" aria-hidden />}
    </button>
  )
}

/** Windows and Linux: the application's menus, each opened under its name. */
function MenuBar(): ReactNode {
  const [names, setNames] = useState<string[]>([])
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => {
    let current = true
    void api.menuBar().then((n) => current && setNames(n))
    return () => {
      current = false
    }
  }, [])
  const show = async (index: number, el: HTMLElement): Promise<void> => {
    const r = el.getBoundingClientRect()
    setOpen(index)
    await api.openMenuBar(index, r.left, r.bottom)
    setOpen(null)
  }
  return (
    <div className="title-bar-menus" role="menubar">
      {names.map((name, i) => (
        <button key={name} role="menuitem" className={`title-bar-menu${open === i ? ' open' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={(e) => void show(i, e.currentTarget)}>
          {name}
        </button>
      ))}
    </div>
  )
}

/** With auto-save on, where the active database's saving stands: Saved, Saving…, Editing (waits for Done), Not Saved. */
/** The active database's auto-save state, as the toolbar's Save button shows it (CR-041). */
function useSaveState(): SaveButton {
  const { view, dirty, saveError, filePath, draft, draftChanged } = useStore()
  const writing = useStore((s) => !!s.docId && s.writing.has(s.docId))
  const autoSave = useStore((s) => s.settings.autoSave)
  return useShownState(saveButtonState({ view, dirty, saveError, filePath, draft: !!draft, draftChanged, writing }, autoSave))
}

function SaveStatus(): ReactNode {
  const filePath = useStore((s) => s.filePath)
  const saveError = useStore((s) => s.saveError)
  const state = useSaveState()
  if (state === 'plain') return null
  const label = { saved: t('save.saved'), saving: t('save.saving'), waiting: t('save.editing'), failed: t('save.notSaved') }[state]
  const tip = {
    saved: t('save.savedStatusTip'),
    saving: t('save.savingTip'),
    waiting: t('save.waitingTip'),
    failed: t('save.failedStatusTip', { file: fileName(filePath), error: saveError ?? '' })
  }[state]
  return (
    <span className={`title-bar-status save-${state}`} title={tip} role="status">
      {label}
    </span>
  )
}

/** Turns auto-save on or off (Settings → General → Save automatically), from the title bar. */
function AutoSaveSwitch(): ReactNode {
  const on = useStore((s) => s.settings.autoSave === 'change')
  const state = useSaveState()
  return (
    <button
      className={`title-bar-button auto-save-switch${on ? ' on' : ''} save-${state}`}
      role="switch"
      aria-checked={on}
      aria-label={t('prefs.autoSave')}
      title={on ? t('autoSave.onTip') : t('autoSave.offTip')}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void updateSettings({ autoSave: on ? 'off' : 'change' })}
    >
      <span className="switch-track">
        {/* Where the switch's handle isn't: the state, as the Save button's badge — saved, saving, waiting, failed. */}
        <svg className="switch-mark" viewBox="0 0 10 10" aria-hidden="true">
          {state === 'saving' ? (
            <g className="switch-turn">
              <path d="M8 5a3 3 0 1 1-0.9-2.1" />
              <path d="M7.4 1.3v1.8h-1.8" />
            </g>
          ) : state === 'failed' ? (
            <>
              <path d="M5 1.6 1.6 8h6.8z" />
              <path d="M5 4.2v1.6" />
            </>
          ) : state === 'waiting' ? (
            <circle cx="5" cy="5" r="1.2" className="switch-dot" />
          ) : (
            <path d="M2 5.2 4.1 7.2 8 3" />
          )}
        </svg>
        <span className="switch-handle" />
      </span>
    </button>
  )
}

/**
 * Shows or hides the inspector; its icon says where it is and whether it is shown. A right-click moves it (CR-061).
 */
function InspectorButton(): ReactNode {
  // The Overview page takes its place (CR-096).
  const overview = useStore((s) => s.overview)
  const shown = useStore(inspectorShown) && !overview
  const position = useStore((s) => s.settings.inspectorPosition)
  const mod = mac ? '⌘' : 'Ctrl+'
  const menu = async (): Promise<void> => {
    const choice = await api.showContextMenu([
      { id: 'show', label: t('menu.showInspector'), checked: shown },
      { type: 'separator' },
      { id: 'right', label: t('menu.inspectorRight'), checked: position === 'right' },
      { id: 'bottom', label: t('menu.inspectorBottom'), checked: position === 'bottom' }
    ])
    if (choice === 'show') showInspector(!shown)
    else if (choice === 'right' || choice === 'bottom') void updateSettings({ inspectorPosition: choice })
  }
  return (
    <button
      className={`title-bar-button${shown ? ' on' : ''}`}
      title={`${t('menu.toggleInspector')} (${mod}I)`}
      aria-label={t('toolbar.inspector')}
      aria-pressed={shown}
      disabled={overview}
      data-position={position}
      onClick={() => showInspector(!shown)}
      onContextMenu={(e) => {
        e.preventDefault()
        void menu()
      }}
    >
      <Glyph name={`panel-${position}${shown ? '-shown' : ''}`} size={17} />
    </button>
  )
}
