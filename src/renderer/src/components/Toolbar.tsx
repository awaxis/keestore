import type { ReactNode } from 'react'
import { addEntry, addGroup, lock, requestDelete, save, toolbarContextMenu, updateSettings, useStore } from '../store'
import { Glyph, type GlyphName } from './Icons'
import { SearchBox } from './SearchBox'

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

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

export function Toolbar(): ReactNode {
  const { focus, selectedEntryId, selectedGroupId, db, dirty, settings, draft } = useStore()
  if (settings.toolbarStyle === 'hidden') return null

  const isRoot = db && selectedGroupId === db.getDefaultGroup().uuid.id
  const canDelete = focus === 'entry' ? !!selectedEntryId : !!selectedGroupId && !isRoot

  return (
    <div
      className={`toolbar toolbar-${settings.toolbarPosition} toolbar-${settings.toolbarStyle}`}
      onContextMenu={(e) => {
        if ((e.target as HTMLElement).closest('input, .search-panel')) return
        e.preventDefault()
        toolbarContextMenu()
      }}
    >
      <div className="toolbar-group">
        <ToolButton icon="add-entry" label="Add Entry" title={`Add Entry (${mod}N)`} onClick={addEntry} />
        <ToolButton icon="add-group" label="Add Group" title="Add Group" onClick={addGroup} />
        <ToolButton icon="delete" label="Delete" title="Delete" onClick={requestDelete} disabled={!canDelete || !!draft} />
        <ToolButton icon="save" label="Save" title={`Save (${mod}S)`} onClick={() => void save()} disabled={!dirty && !draft} />
      </div>
      <SearchBox inToolbar />
      <div className="toolbar-group">
        <ToolButton icon="dice" label="Password Generator" title={`Password Generator (${mod}G)`} onClick={() => useStore.setState({ modal: { type: 'generator' } })} />
        <ToolButton icon="options" label="Settings" title={`Settings (${mod},)`} onClick={() => useStore.setState({ modal: { type: 'preferences' } })} />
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
