import { t } from '@shared/i18n'
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { actionsMenu, addMenu, fileName, guard, lock, requestDelete, save, toolbarContextMenu, updateSettings, useStore } from '../store'
import { SAVING_MIN_SHOWN, saveButtonState, type SaveButton } from '../unsaved'
import { Glyph, type GlyphName } from './Icons'
import { SearchBox } from './SearchBox'
import { useRecent } from '../recentPasswords'

function ToolButton(props: { icon: GlyphName; label: string; title: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void; disabled?: boolean; active?: boolean; menu?: boolean; dot?: boolean }): ReactNode {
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
function useShownState(state: SaveButton): SaveButton {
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
const shiftComma = window.keestore.platform === 'darwin' ? '⇧⌘,' : 'Ctrl+Shift+,'

export function Toolbar(): ReactNode {
  const { focus, multi, selectedEntryId, selectedGroupId, db, settings, draft, readOnly } = useStore()
  const notSaved = useRecent((s) => s.list.length)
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
        <ToolButton
          icon="add-entry"
          label={t('toolbar.add')}
          title={t('toolbar.addTip')}
          menu
          disabled={readOnly || !db}
          onClick={(e) => {
            // A menu, not an action: a click by mistake adds nothing.
            const r = e.currentTarget.getBoundingClientRect()
            addMenu({ x: r.left, y: r.bottom + 2 })
          }}
        />
        <ToolButton icon="delete" label={t('delete')} title={t('delete')} onClick={requestDelete} disabled={!canDelete || !!draft || readOnly} />
        <SaveToolButton />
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
        <ToolButton
          icon="dice"
          label={t('toolbar.generator')}
          title={notSaved ? t('toolbar.generatorNotSaved', { n: notSaved }) : `${t('toolbar.generatorTip')} (${mod}G)`}
          onClick={() => useStore.setState({ modal: { type: 'generator' } })}
          dot={notSaved > 0}
        />
        <ToolButton icon="gear" label={t('settings')} title={`${t('settings')} (${mod},)`} onClick={() => useStore.setState({ modal: { type: 'preferences' } })} />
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
