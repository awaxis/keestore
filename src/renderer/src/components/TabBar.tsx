import { t } from '@shared/i18n'
import type { DocInfo } from '@shared/engine'
import { useEffect, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { askHosted, hostedItems, chooseAndOpen, closeDatabase, fileName, lock, moveTabTo, placeText, showOpenFile, switchTab, useStore, type Tab } from '../store'
import { isHostedLocation, parseVersion } from '@shared/hosted'
import { useVault } from '../vaultLink'
import { backgroundOf, tabOpacityOf, useBackgrounds, type Background } from '../background'
import { colorOf } from './Background'
import { HostedMark } from './HostedStatus'
import { Glyph } from './Icons'

const api = window.keestore

/** What a dragged tab carries (CR-059): its window and its database, nothing else. */
const TAB_TYPE = 'application/x-keestore-tab'

/** The names of databases seen unlocked in this window, by tab: a tab locked again keeps it. Never written to disk. */
const knownNames = new Map<string, string>()

/**
 * What each tab is called: its database's name, the last one seen while it is locked, or its file name when no name
 * is known. Tabs whose databases have the same name show their file names too.
 */
export function tabLabels(tabs: Tab[], docs: DocInfo[] | undefined): Map<string, string> {
  for (const tab of tabs) {
    const info = tab.locked ? undefined : docs?.find((d) => d.doc === tab.id)
    if (info) knownNames.set(tab.id, info.title.trim())
  }
  for (const id of knownNames.keys()) if (!tabs.some((tab) => tab.id === id)) knownNames.delete(id)
  const names = new Map(tabs.map((tab) => [tab.id, knownNames.get(tab.id) ?? '']))
  const count = new Map<string, number>()
  for (const name of names.values()) if (name) count.set(name, (count.get(name) ?? 0) + 1)
  return new Map(
    tabs.map((tab) => {
      const name = names.get(tab.id)!
      // An earlier version has its database's name: its number tells them apart.
      if (!name || parseVersion(tab.filePath)) return [tab.id, fileName(tab.filePath)]
      const file = isHostedLocation(tab.filePath) ? t('hosted.whereAccount') : fileName(tab.filePath)
      return [tab.id, count.get(name)! > 1 ? t('tab.nameAndFile', { name, file }) : name]
    })
  )
}

/** The colour of the database's background, as strong as chosen, fading down from the tab's top; none without a background. */
function tint(b: Background): CSSProperties | undefined {
  return b.pattern === 'none' ? undefined : ({ '--tab-color': `color-mix(in srgb, ${colorOf(b.color)} ${Math.round(tabOpacityOf(b) * 100)}%, transparent)` } as CSSProperties)
}

/** Closes a tab (asking about unsaved changes, so it is shown first). */
function closeTab(id: string): void {
  switchTab(id)
  if (useStore.getState().docId === id) closeDatabase()
}

async function tabMenu(tab: Tab): Promise<void> {
  switchTab(tab.id)
  const several = useStore.getState().tabs.length > 1
  const choice = await api.showContextMenu([
    { id: 'lock', label: t('menu.lock'), enabled: !tab.locked },
    { id: 'new-window', label: t('menu.openInNewWindow'), enabled: several },
    { type: 'separator' },
    ...(isHostedLocation(tab.filePath) ? [...hostedItems(), { type: 'separator' as const }] : []),
    { id: 'close', label: t('menu.close') }
  ])
  if (choice === 'hosted-versions' || choice === 'hosted-rename' || choice === 'hosted-delete') askHosted(choice, tab.filePath!, fileName(tab.filePath))
  if (choice === 'lock') lock()
  if (choice === 'new-window') api.tearOffTab(tab.id, false)
  if (choice === 'close') closeTab(tab.id)
}

/** The "+" button: open or create a database, or open a recent one, in this window. */
async function addMenu(): Promise<void> {
  const recent = useStore.getState().settings.recentFiles.slice(0, 10)
  const choice = await api.showContextMenu([
    { id: 'open', label: t('menu.openDatabase') },
    { id: 'new', label: t('menu.newDatabase') },
    ...(useStore.getState().hosted.offered ? [{ id: 'hosted', label: t('menu.openHosted') }] : []),
    ...(recent.length ? [{ type: 'separator' as const }, ...recent.map((path, i) => ({ id: `recent:${i}`, label: fileName(path) }))] : [])
  ])
  if (choice === 'open') void chooseAndOpen()
  else if (choice === 'new') useStore.setState({ modal: { type: 'new-database' } })
  else if (choice === 'hosted') useStore.setState({ modal: { type: 'open-hosted' } })
  else if (choice?.startsWith('recent:')) {
    const path = recent[Number(choice.slice(7))]
    if (path) showOpenFile(path)
  }
}

/** Where a tab dropped at `x` goes: the number of tabs (other than `moving`) whose middle is left of it. */
function dropIndex(bar: HTMLElement, x: number, moving: string | null): number {
  let index = 0
  for (const el of bar.querySelectorAll<HTMLElement>('.doc-tab')) {
    if (el.dataset.doc === moving) continue
    const r = el.getBoundingClientRect()
    if (r.left + r.width / 2 < x) index++
  }
  return index
}

/**
 * Where the drop marker goes for `index`, from the bar's left edge: before the first other tab, or after the one before
 * it. Null when the drop leaves the order as it is (the dragged tab of this window, back where it was).
 */
function markerX(bar: HTMLElement, index: number, moving: string | null): number | null {
  const all = [...bar.querySelectorAll<HTMLElement>('.doc-tab')]
  if (moving && all.findIndex((el) => el.dataset.doc === moving) === index) return null
  const others = all.filter((el) => el.dataset.doc !== moving)
  const left = bar.getBoundingClientRect().left
  if (!others.length) return null
  // In the 1 px gap between two tabs: after the tab before, or before the first one.
  return index === 0 ? others[0].getBoundingClientRect().left - left - 1 : others[index - 1].getBoundingClientRect().right - left
}

/** Whether a tab (of this window or another) is being dragged over this window. */
function useTabDragged(): boolean {
  const [dragged, setDragged] = useState(false)
  useEffect(() => {
    // Entering a child leaves its parent: count, and stop at 0.
    let depth = 0
    const enter = (e: globalThis.DragEvent): void => {
      if (!e.dataTransfer?.types.includes(TAB_TYPE)) return
      depth++
      setDragged(true)
    }
    const leave = (e: globalThis.DragEvent): void => {
      if (!e.dataTransfer?.types.includes(TAB_TYPE)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragged(false)
    }
    const end = (): void => {
      depth = 0
      setDragged(false)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', end)
    window.addEventListener('dragend', end)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', end)
      window.removeEventListener('dragend', end)
    }
  }, [])
  return dragged
}

/**
 * One tab per open database, and the "+" button. Tabs move by dragging, within the window or to another (CR-059).
 * Shown with two databases or more, when the user wants it always (View menu), or while a tab is dragged over the
 * window, so that it can be dropped there.
 */
export function TabBar(): ReactNode {
  const { tabs, docId, hosted } = useStore()
  const always = useStore((s) => s.settings.alwaysShowTabBar)
  const [over, setOver] = useState(false)
  const [dragging, setDragging] = useState<string | null>(null)
  const [marker, setMarker] = useState<number | null>(null)
  const tabDragged = useTabDragged()
  const { kept, preview } = useBackgrounds()
  // Asked again when a database is unlocked or locked, and after each change (a new name).
  const docs = useVault<DocInfo[]>({ action: 'docs' }, tabs.map((tab) => `${tab.id}:${tab.locked}`).join())
  const labels = tabLabels(tabs, docs)
  if (tabs.length < 2 && !always && !tabDragged) return null

  const dragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (!e.dataTransfer.types.includes(TAB_TYPE)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setOver(true)
    // The dragged tab is known only when it is this window's: another window's goes anywhere.
    setMarker(markerX(e.currentTarget, dropIndex(e.currentTarget, e.clientX, dragging), dragging))
  }
  const dragLeave = (e: DragEvent<HTMLDivElement>): void => {
    // Leaving for one of its tabs is not leaving the bar.
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
    setOver(false)
    setMarker(null)
  }
  const drop = (e: DragEvent<HTMLDivElement>): void => {
    setOver(false)
    setMarker(null)
    if (!e.dataTransfer.types.includes(TAB_TYPE)) return
    e.preventDefault()
    let moved: { window?: unknown; doc?: unknown }
    try {
      moved = JSON.parse(e.dataTransfer.getData(TAB_TYPE))
    } catch {
      return
    }
    if (typeof moved.doc !== 'string' || typeof moved.window !== 'number') return
    const mine = moved.window === api.windowSerial
    const index = dropIndex(e.currentTarget, e.clientX, mine ? moved.doc : null)
    if (mine) moveTabTo(moved.doc, index)
    else api.takeTab(moved.window, moved.doc, index)
  }

  return (
    <div className={`tab-bar${over ? ' drop-target' : ''}`} role="tablist" onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      {marker !== null && <div className="tab-drop-marker" style={{ left: marker }} />}
      {tabs.map((tab) => {
        // The one being chosen in the dialog is shown at once, as on the page.
        const color = tint((tab.id === docId && preview) || backgroundOf(kept, tab.filePath))
        return (
          <div
            key={tab.id}
            style={color}
            role="tab"
            data-doc={tab.id}
            aria-selected={tab.id === docId}
            className={`doc-tab${tab.id === docId ? ' active' : ''}${tab.locked ? ' locked' : ''}${color ? ' tinted' : ''}${dragging === tab.id ? ' dragging' : ''}`}
            title={placeText(hosted, tab.filePath)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(TAB_TYPE, JSON.stringify({ window: api.windowSerial, doc: tab.id }))
              e.dataTransfer.effectAllowed = 'move'
              setDragging(tab.id)
            }}
            onDragEnd={(e) => {
              setDragging(null)
              setMarker(null)
              // Taken by no tab bar: out of the window, it opens in a new one there.
              if (e.dataTransfer.dropEffect === 'none') api.tearOffTab(tab.id, true)
            }}
            onClick={() => switchTab(tab.id)}
            onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
            onContextMenu={(e) => {
              e.preventDefault()
              void tabMenu(tab)
            }}
          >
            <button
              className="doc-tab-close"
              title={t('menu.close')}
              aria-label={t('menu.close')}
              onClick={(e) => {
                e.stopPropagation()
                closeTab(tab.id)
              }}
            >
              <Glyph name="close" size={10} />
            </button>
            {tab.locked && (
              <span className="doc-tab-lock" title={t('tab.locked')}>
                <Glyph name="lock" size={11} />
              </span>
            )}
            <HostedMark path={tab.filePath} />
            <span className="doc-tab-name">{labels.get(tab.id)}</span>
            {tab.readOnly && !tab.locked && <span className="doc-tab-readonly">{t('tab.readOnly')}</span>}
            {tab.dirty && <span className="doc-tab-dirty" title={t('tab.unsaved')} />}
          </div>
        )
      })}
      <button className="doc-tab-add" title={t('tab.add')} aria-label={t('tab.add')} onClick={() => void addMenu()}>
        <Glyph name="plus" size={12} />
      </button>
    </div>
  )
}
