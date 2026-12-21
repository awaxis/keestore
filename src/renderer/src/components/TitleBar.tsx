import { t } from '@shared/i18n'
import { TITLE_BAR_HEIGHT } from '@shared/api'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { updateSettings, useStore } from '../store'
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
      <InspectorButton />
    </div>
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

/**
 * Shows or hides the inspector; its icon says where it is and whether it is shown. A right-click moves it (CR-061).
 */
function InspectorButton(): ReactNode {
  const shown = useStore((s) => s.settings.showInspector)
  const position = useStore((s) => s.settings.inspectorPosition)
  const mod = mac ? '⌘' : 'Ctrl+'
  const menu = async (): Promise<void> => {
    const choice = await api.showContextMenu([
      { id: 'show', label: t('menu.showInspector'), checked: shown },
      { type: 'separator' },
      { id: 'right', label: t('menu.inspectorRight'), checked: position === 'right' },
      { id: 'bottom', label: t('menu.inspectorBottom'), checked: position === 'bottom' }
    ])
    if (choice === 'show') void updateSettings({ showInspector: !shown })
    else if (choice === 'right' || choice === 'bottom') void updateSettings({ inspectorPosition: choice })
  }
  return (
    <button
      className={`title-bar-button${shown ? ' on' : ''}`}
      title={`${t('menu.toggleInspector')} (${mod}I)`}
      aria-label={t('toolbar.inspector')}
      aria-pressed={shown}
      data-position={position}
      onClick={() => void updateSettings({ showInspector: !shown })}
      onContextMenu={(e) => {
        e.preventDefault()
        void menu()
      }}
    >
      <Glyph name={`panel-${position}${shown ? '-shown' : ''}`} size={17} />
    </button>
  )
}
