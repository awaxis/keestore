import { t } from '@shared/i18n'
import type { MouseEvent, ReactNode } from 'react'
import { actionsMenu, addEntry, addGroup, guard, lock, requestDelete, save, toolbarContextMenu, updateSettings, useStore } from '../store'
import { Glyph, type GlyphName } from './Icons'
import { SearchBox } from './SearchBox'

function ToolButton(props: { icon: GlyphName; label: string; title: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean; active?: boolean; menu?: boolean }): ReactNode {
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
      </span>
      <span className="tool-label">{props.label}</span>
    </button>
  )
}

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'
const shiftComma = window.keestore.platform === 'darwin' ? '⇧⌘,' : 'Ctrl+Shift+,'

export function Toolbar(): ReactNode {
  const { focus, multi, selectedEntryId, selectedGroupId, db, dirty, settings, draft } = useStore()
  if (settings.toolbarStyle === 'hidden') return null

  const isRoot = db && selectedGroupId === db.getDefaultGroup().uuid.id
  const canDelete = multi?.kind === focus || (focus === 'entry' ? !!selectedEntryId : !!selectedGroupId && !isRoot)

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
        <ToolButton icon="add-entry" label={t('toolbar.addEntry')} title={`${t('menu.addEntry')} (${mod}N)`} onClick={addEntry} />
        <ToolButton icon="add-group" label={t('toolbar.addGroup')} title={t('menu.addGroup')} onClick={addGroup} />
        <ToolButton icon="delete" label={t('delete')} title={t('delete')} onClick={requestDelete} disabled={!canDelete || !!draft} />
        <ToolButton icon="save" label={t('save')} title={`${t('save')} (${mod}S)`} onClick={() => void save()} disabled={!dirty && !draft} />
        <ToolButton
          icon="more"
          label={t('toolbar.actions')}
          title={t('toolbar.actionsTip')}
          menu
          disabled={!db}
          onClick={(e) => {
            // Under the button, as a drop-down menu.
            const r = e.currentTarget.getBoundingClientRect()
            actionsMenu({ x: r.left, y: r.bottom + 2 })
          }}
        />
      </div>
      <SearchBox inToolbar />
      <div className="toolbar-group">
        <ToolButton icon="dice" label={t('toolbar.generator')} title={`${t('toolbar.generatorTip')} (${mod}G)`} onClick={() => useStore.setState({ modal: { type: 'generator' } })} />
        <ToolButton icon="options" label={t('settings')} title={`${t('settings')} (${mod},)`} onClick={() => useStore.setState({ modal: { type: 'preferences' } })} />
        <ToolButton
          icon="database"
          label={t('toolbar.database')}
          title={`${t('db.title')} (${shiftComma})`}
          onClick={() => guard(() => useStore.setState({ modal: { type: 'database-settings' } }))}
          disabled={!db}
        />
        <ToolButton icon="lock" label={t('toolbar.lock')} title={`${t('toolbar.lock')} (${mod}L)`} onClick={lock} />
        <ToolButton
          icon="inspector"
          label={t('toolbar.inspector')}
          title={`${t('menu.toggleInspector')} (${mod}I)`}
          active={settings.showInspector}
          onClick={() => void updateSettings({ showInspector: !settings.showInspector })}
        />
      </div>
    </div>
  )
}
