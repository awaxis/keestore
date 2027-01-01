import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import type { MenuCommand } from '@shared/api'
import { t } from '@shared/i18n'
import { EntryTable } from './components/EntryTable'
import { GroupTree } from './components/GroupTree'
import { Inspector } from './components/Inspector'
import { NarrowMain } from './components/NarrowMain'
import { BrowserPrompts } from './components/BrowserPrompts'
import { TitleBar } from './components/TitleBar'
import { TabBar } from './components/TabBar'
import { Modals } from './components/Modals'
import { startBrowserBridge } from './browserBridge'
import { startPanelBridge } from './panelBridge'
import { Toolbar } from './components/Toolbar'
import { UnsavedStripe } from './components/UnsavedStripe'
import { UpdateStripe, checkForUpdates, startUpdateNotices } from './components/UpdateStripe'
import { SharesGoneStripe } from './components/SharesGoneStripe'
import { HostedStripe } from './components/HostedStatus'
import {
  addEntry,
  addFromTemplate,
  addGroup,
  customizeToolbar,
  showInspector,
  showSearch,
  autoLock,
  beginEdit,
  cancelEdit,
  chooseAndOpen,
  openShareDialog,
  shareItems,
  closeDatabase,
  autoType,
  copyField,
  copyTotp,
  copyItem,
  duplicateItem,
  moveGroupStep,
  fileChanged,
  guard,
  inspectorShown,
  loadSettings,
  lock,
  pasteItem,
  requestDelete,
  save,
  saveAs,
  chooseImport, importPasskeys, importPasskeyToSelection,
  showOpenFile,
  syncDocumentState,
  switchTabBy,
  switchTab,
  releaseTab,
  adoptTab,
  tabCount,
  askCopyToAccount,
  hostedChanged,
  startUsedEntries,
  undoOrRedo,
  useStore
} from './store'
import { Overview } from './components/Overview'
import { UnlockView, WelcomeView } from './views/StartViews'

const api = window.keestore

// ---------------------------------------------------------------- resizable panes

function usePaneWidth(key: string, initial: number): [number, (w: number) => void] {
  const [w, setW] = useState(() => {
    try {
      return Number(localStorage.getItem(key)) || initial
    } catch {
      return initial
    }
  })
  const save = (next: number): void => {
    setW(next)
    try {
      localStorage.setItem(key, String(Math.round(next)))
    } catch {
      /* layout preference only */
    }
  }
  return [w, save]
}

export function useWindowWidth(): number {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return width
}

/**
 * A draggable divider. Widths are computed from where the drag started, so the pane
 * follows the pointer exactly. `side` says which pane it resizes: the one on its left or right.
 */
function Splitter(props: { width: number; side: 'left' | 'right'; onResize: (w: number) => void }): ReactNode {
  const onPointerDown = (e: ReactPointerEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = props.width
    const sign = props.side === 'left' ? 1 : -1
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing')
    const move = (ev: PointerEvent): void => props.onResize(startWidth + sign * (ev.clientX - startX))
    const up = (): void => {
      document.body.classList.remove('resizing')
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }
  return <div className="splitter" role="separator" aria-orientation="vertical" onPointerDown={onPointerDown} />
}

/**
 * The divider between the list and the inspector under it (CR-055): dragging it up makes the inspector taller.
 * The arrow keys move it too.
 */
function RowSplitter(props: { height: number; onResize: (h: number) => void }): ReactNode {
  const onPointerDown = (e: ReactPointerEvent): void => {
    e.preventDefault()
    const startY = e.clientY
    const startHeight = props.height
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    document.body.classList.add('resizing-rows')
    const move = (ev: PointerEvent): void => props.onResize(startHeight - (ev.clientY - startY))
    const up = (): void => {
      document.body.classList.remove('resizing-rows')
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }
  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    props.onResize(props.height + (e.key === 'ArrowUp' ? 16 : -16))
  }
  return (
    <div
      className="splitter horizontal"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('splitter.inspectorHeight')}
      title={t('splitter.inspectorHeight')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  )
}

/** The height of an element, followed as it changes. */
function useHeight(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setHeight(el.clientHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, height]
}

const MIN_SIDEBAR = 150
const MIN_LIST = 260
const MIN_INSPECTOR = 260
/** Under the list (CR-055): the heights each keeps; when the window is too short, the inspector gives way first. */
const MIN_LIST_HEIGHT = 160
const MIN_INSPECTOR_HEIGHT = 180
const SHORTEST_INSPECTOR = 80

/** The panes of an open database: group tree, entry list, inspector (also the share viewer's, CR-072). */
/** CR-085: `narrow` (the share viewer on a phone): one pane at a time, see NarrowMain. */
export function MainView({ narrow = false }: { narrow?: boolean }): ReactNode {
  if (narrow)
    return (
      <div className="main narrow-main">
        <NarrowMain />
      </div>
    )
  return <WideMain />
}

function WideMain(): ReactNode {
  const { settings, draft } = useStore()
  const overview = useStore((s) => s.overview)
  // The Overview page takes the inspector's place too; the setting stays as it is.
  const inspectorOn = useStore(inspectorShown) && !overview
  const [sidebarPref, setSidebar] = usePaneWidth('keestore.sidebar', 220)
  const [inspectorPref, setInspector] = usePaneWidth('keestore.inspector', 320)
  const [inspectorHeightPref, setInspectorHeight] = usePaneWidth('keestore.inspectorHeight', 300)
  const [columnRef, columnHeight] = useHeight()
  const windowWidth = useWindowWidth()
  const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(Math.max(min, max), v))
  const atBottom = settings.inspectorPosition === 'bottom'

  // The panes may take any width as long as the entry list keeps MIN_LIST pixels.
  const inspectorSpace = inspectorOn && !atBottom ? Math.min(inspectorPref, windowWidth - MIN_SIDEBAR - MIN_LIST) : 0
  const sidebar = clamp(sidebarPref, MIN_SIDEBAR, windowWidth - MIN_LIST - inspectorSpace)
  const inspector = clamp(inspectorPref, MIN_INSPECTOR, windowWidth - sidebar - MIN_LIST)
  // Under the list: the list keeps its minimum; the inspector shrinks below its own before the list does.
  const roomBelow = Math.max(SHORTEST_INSPECTOR, columnHeight - MIN_LIST_HEIGHT)
  const inspectorHeight = Math.min(Math.max(inspectorHeightPref, MIN_INSPECTOR_HEIGHT), roomBelow)
  const toolbar = <Toolbar />

  return (
    <div className={`main toolbar-at-${settings.toolbarPosition} inspector-at-${settings.inspectorPosition}${draft ? ' is-editing' : ''}`}>
      {settings.toolbarPosition === 'top' && toolbar}
      <UnsavedStripe />
      <UpdateStripe />
      <SharesGoneStripe />
      <HostedStripe />
      <div className="panes">
        <div style={{ width: sidebar }} className="pane-fixed">
          <GroupTree />
        </div>
        <Splitter width={sidebar} side="left" onResize={(w) => setSidebar(clamp(w, MIN_SIDEBAR, windowWidth - MIN_LIST - inspectorSpace))} />
        <div className={`pane-flex${atBottom ? ' pane-column' : ''}`} ref={columnRef}>
          {overview ? <Overview /> : <EntryTable />}
          {atBottom && inspectorOn && (
            <>
              <RowSplitter height={inspectorHeight} onResize={(h) => setInspectorHeight(clamp(h, MIN_INSPECTOR_HEIGHT, roomBelow))} />
              <div style={{ height: inspectorHeight }} className="pane-bottom">
                <Inspector />
              </div>
            </>
          )}
        </div>
        {inspectorOn && !atBottom && (
          <>
            <Splitter width={inspector} side="right" onResize={(w) => setInspector(clamp(w, MIN_INSPECTOR, windowWidth - sidebar - MIN_LIST))} />
            <div style={{ width: inspector }} className="pane-fixed">
              <Inspector />
            </div>
          </>
        )}
      </div>
      {settings.toolbarPosition === 'bottom' && toolbar}
    </div>
  )
}


// ---------------------------------------------------------------- app

function runMenuCommand(cmd: MenuCommand): void {
  const { db, modal } = useStore.getState()
  if (cmd === 'undo' || cmd === 'redo') return undoOrRedo(cmd)
  if (modal && cmd !== 'preferences') return
  switch (cmd) {
    case 'new-database':
      return useStore.setState({ modal: { type: 'new-database' } })
    case 'open-database':
      return void chooseAndOpen()
    case 'open-shared-link':
      return openShareDialog()
    case 'open-hosted':
      return useStore.setState({ modal: { type: 'open-hosted' } })
    case 'import-csv':
      return void chooseImport('csv')
    case 'import-browser':
      return void chooseImport('browser')
    case 'import-1pux':
      return void chooseImport('1pux')
    case 'import-opvault':
      return void chooseImport('opvault')
    case 'import-bitwarden':
      return void chooseImport('bitwarden')
    case 'import-proton':
      return void chooseImport('proton')
    case 'import-keepass-xml':
      return void chooseImport('keepass-xml')
    case 'import-kdb':
      return void chooseImport('kdb')
    case 'import-kdbx':
      return void chooseImport('kdbx')
    case 'import-passkey':
      return importPasskeyToSelection()
    case 'import-passkey-files':
      return void importPasskeys(null, null)
    case 'preferences':
      return useStore.setState({ modal: { type: 'preferences' } })
    case 'about':
      return useStore.setState({ modal: { type: 'about' } })
    case 'check-updates':
      return void checkForUpdates()
    case 'password-generator':
      return useStore.setState({ modal: { type: 'generator' } })
    case 'close-database':
      return closeDatabase()
    case 'next-tab':
      return switchTabBy(1)
    case 'previous-tab':
      return switchTabBy(-1)
    case 'tab-new-window': {
      const { docId } = useStore.getState()
      if (docId && tabCount() > 1) window.keestore.tearOffTab(docId, false)
      return
    }
  }
  if (!db) return
  switch (cmd) {
    case 'save':
      return void save()
    case 'save-as':
      return void saveAs()
    case 'copy-to-account':
      return askCopyToAccount()
    case 'share':
      return shareItems()
    case 'lock':
      return lock()
    case 'add-entry':
      return addEntry()
    case 'add-group':
      return addGroup()
    case 'delete':
      return requestDelete()
    case 'edit':
      return void beginEdit()
    case 'find':
      return showSearch()
    case 'customize-toolbar':
      return customizeToolbar()
    case 'duplicate':
      return duplicateItem()
    case 'group-up':
      return moveGroupStep(-1)
    case 'group-down':
      return moveGroupStep(1)
    case 'copy-item':
      return copyItem()
    case 'paste-item':
      return pasteItem()
    case 'copy-username':
      return void copyField('UserName')
    case 'copy-password':
      return void copyField('Password')
    case 'copy-totp':
      return void copyTotp()
    case 'copy-url':
      return void copyField('URL')
    case 'auto-type':
      return autoType()
    case 'database-settings':
      return guard(() => useStore.setState({ modal: { type: 'database-settings' } }))
    case 'export-csv':
      return guard(() => useStore.setState({ modal: { type: 'export', format: 'csv' } }))
    case 'export-xml2':
      return guard(() => useStore.setState({ modal: { type: 'export', format: 'xml2' } }))
    case 'export-xml1':
      return guard(() => useStore.setState({ modal: { type: 'export', format: 'xml1' } }))
    case 'export-group': {
      const groupId = useStore.getState().selectedGroupId
      return guard(() => groupId && useStore.setState({ modal: { type: 'export-group', groupId } }))
    }
    case 'toggle-inspector':
      if (useStore.getState().overview) return
      return showInspector(!inspectorShown(useStore.getState()))
  }
}

const isTextInput = (el: Element | null): boolean =>
  !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable)

export default function App(): ReactNode {
  const view = useStore((s) => s.view)
  const toast = useStore((s) => s.toast)
  useStore((s) => s.settings.language) // draws everything again when it changes
  const toolbarAtBottom = useStore((s) => s.settings.toolbarPosition === 'bottom')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    void loadSettings().then(() => setReady(true))
    syncDocumentState()
    void api.hostedOverview().then(hostedChanged)
    void api.getClipboardClear().then((clipboardClear) => useStore.setState({ clipboardClear }))
    const offs = [
      api.onMenuCommand(runMenuCommand),
      api.onTemplate((id) => {
        const { modal, browserPrompts } = useStore.getState()
        if (!modal && !browserPrompts.length) addFromTemplate(id)
      }),
      api.onLockRequest(() => void autoLock()),
      api.onOpenFile((path) => showOpenFile(path)),
      // Several windows (CR-059): a tab shown, given to another window, or coming from one.
      api.onShowTab((doc) => switchTab(doc)),
      api.onReleaseTab(({ id, doc }) => void releaseTab(doc).then((tab) => api.tabReleased(id, tab, tabCount()))),
      api.onAdoptTab(({ tab, index }) => adoptTab(tab, index)),
      api.onSettingsChanged((settings) => useStore.setState({ settings })),
      api.onClipboardClear((clipboardClear) => useStore.setState({ clipboardClear })),
      startUsedEntries(),
      startBrowserBridge(),
      startPanelBridge(),
      api.onFileChanged(fileChanged),
      api.onHostedChanged(hostedChanged),
      startUpdateNotices()
    ]
    // Now it listens: main may send the files to open and the tabs to adopt.
    api.pageReady()

    const onKey = (e: KeyboardEvent): void => {
      const { db, draft, modal, focus, selectedEntryId, browserPrompts } = useStore.getState()
      if (!db || modal || browserPrompts.length) return
      const mod = api.platform === 'darwin' ? e.metaKey : e.ctrlKey
      const plainMod = mod && !e.shiftKey && !e.altKey
      const inLists = !isTextInput(document.activeElement) && !!document.activeElement?.closest('.table-body, .tree')
      const key = e.key.toLowerCase()
      // ⌘C / Ctrl+C copies the password in the entry list,
      // and the group itself in the group tree.
      if (plainMod && key === 'c' && inLists && !window.getSelection()?.toString()) {
        e.preventDefault()
        if (focus === 'entry') void copyField('Password')
        else copyItem()
      }
      if (plainMod && key === 'v' && inLists) {
        e.preventDefault()
        pasteItem()
      }
      if (e.key === 'Escape' && draft) {
        e.preventDefault()
        cancelEdit()
      }
      if (e.key === 'Enter' && !draft && !isTextInput(document.activeElement) && document.activeElement?.closest('.table-body, .tree')) {
        e.preventDefault()
        // With no entry selected in the list, there is nothing to open.
        if (focus === 'group' || selectedEntryId) void beginEdit()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      offs.forEach((off) => off())
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  if (!ready) return null
  return (
    <div className={`app${view === 'main' && toolbarAtBottom ? ' toolbar-at-bottom' : ''}`}>
      <TitleBar />
      <TabBar />
      <div className="app-body">
        {view !== 'main' && <UpdateStripe />}
        {view === 'welcome' && <WelcomeView />}
        {view === 'unlock' && <UnlockView />}
        {view === 'main' && <MainView />}
      </div>
      {toast && <div className="toast">{toast}</div>}
      <Modals />
      <BrowserPrompts />
    </div>
  )
}
