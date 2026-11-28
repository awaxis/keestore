import { useEffect, useRef, type ReactNode } from 'react'
import { addEntry, addGroup, closeSearchBar, lock, requestDelete, save, setSearch, toolbarContextMenu, updateSettings, useStore } from '../store'
import { Glyph, type GlyphName } from './Icons'

function ToolButton(props: { icon: GlyphName; label: string; title: string; onClick: () => void; disabled?: boolean; active?: boolean }): ReactNode {
  return (
    <button
      className={`tool-button${props.active ? ' active' : ''}`}
      title={props.title}
      aria-label={props.label}
      onClick={props.onClick}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault() /* keep keyboard focus where it was */}
    >
      <span className="tool-icon">
        <Glyph name={props.icon} />
      </span>
      <span className="tool-label">{props.label}</span>
    </button>
  )
}

/** Dispatched by Find (⌘F / Ctrl+F) to focus whichever search field is on screen. */
export const focusSearchEvent = 'keestore:focus-search'

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

/** The search field. It lives in the toolbar, or above the entry list when the toolbar is hidden. */
export function SearchField({ autoFocus }: { autoFocus?: boolean }): ReactNode {
  const search = useStore((s) => s.search)
  const toolbarHidden = useStore((s) => s.settings.toolbarStyle === 'hidden')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onFocus = (): void => inputRef.current?.select()
    window.addEventListener(focusSearchEvent, onFocus)
    return () => window.removeEventListener(focusSearchEvent, onFocus)
  }, [])

  return (
    <label className="search-field" title={`Search (${mod}F)`}>
      <span className="search-glyph">
        <Glyph name="search" size={14} />
      </span>
      <input
        ref={inputRef}
        type="search"
        placeholder="Search"
        value={search}
        spellCheck={false}
        autoFocus={autoFocus}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          ;(e.target as HTMLInputElement).blur()
          if (toolbarHidden) closeSearchBar()
          else setSearch('')
        }}
      />
    </label>
  )
}

export function Toolbar(): ReactNode {
  const { focus, selectedEntryId, selectedGroupId, db, dirty, settings, draft } = useStore()
  if (settings.toolbarStyle === 'hidden') return null

  const isRoot = db && selectedGroupId === db.getDefaultGroup().uuid.id
  const canDelete = focus === 'entry' ? !!selectedEntryId : !!selectedGroupId && !isRoot

  return (
    <div
      className={`toolbar toolbar-${settings.toolbarPosition} toolbar-${settings.toolbarStyle}`}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('input')) return
        e.preventDefault()
        toolbarContextMenu()
      }}
    >
      <div className="toolbar-group">
        <ToolButton icon="add-entry" label="Add Entry" title={`Add Entry (${mod}N)`} onClick={addEntry} />
        <ToolButton icon="delete" label="Delete" title="Delete" onClick={requestDelete} disabled={!canDelete || !!draft} />
        <ToolButton icon="add-group" label="Add Group" title="Add Group" onClick={addGroup} />
        <ToolButton icon="save" label="Save" title={`Save (${mod}S)`} onClick={() => void save()} disabled={!dirty && !draft} />
      </div>
      <div className="toolbar-spacer" />
      <div className="toolbar-search">
        <SearchField />
      </div>
      <div className="toolbar-group">
        <ToolButton icon="lock" label="Lock" title={`Lock (${mod}L)`} onClick={lock} />
        <ToolButton
          icon="inspector"
          label="Inspector"
          title={`Toggle Inspector (${mod}I)`}
          active={settings.showInspector}
          onClick={() => void updateSettings({ showInspector: !settings.showInspector })}
        />
      </div>
    </div>
  )
}
