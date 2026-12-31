import { t } from '@shared/i18n'
import { useRef, useState, type ReactNode } from 'react'
import { noteParts } from '../kdbx/notes'
import { useVault } from '../vaultLink'
import type { SettingsView } from '@shared/engine'
import { useStore } from '../store'
import { RefButton, RefPreview } from './FieldReference'
import { Glyph } from './Icons'
import { Dialog } from './Modals'

/** Read-only notes: the text as stored, with its links. */
export function NotesText({ text }: { text: string }): ReactNode {
  const down = useRef({ x: 0, y: 0 })
  return noteParts(text).map((p, i) =>
    p.link ? (
      // Not an <a>: text can't be selected from inside one.
      <span
        key={i}
        className="note-link"
        role="link"
        tabIndex={0}
        title={t('field.open')}
        onMouseDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
        onClick={(e) => {
          // Selecting part of a link isn't a click on it.
          if (Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) < 4) window.open(p.text)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') window.open(p.text)
        }}
      >
        {p.text}
      </span>
    ) : (
      p.text
    )
  )
}

export function NotesEdit(props: { value: string; monospace: boolean; onChange: (p: { notes?: string; notesMonospace?: boolean }) => void; labelExtra?: ReactNode; entry?: string }): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null)
  // Custom data of entries and groups came with KDBX 4.
  const docId = useStore((s) => s.docId)
  const supported = !!useVault<SettingsView>(docId ? { action: 'settings', doc: docId } : null)?.kdbx4
  return (
    <div className="field">
      <div className="notes-head">
        <span className="field-label">
          {t('notes')}
          {props.labelExtra}
        </span>
        <span className="notes-head-actions">
          <label className="checkbox small" title={supported ? t('notes.monospaceTip') : t('notes.kdbx4')}>
            <input type="checkbox" checked={props.monospace} disabled={!supported} onChange={(e) => props.onChange({ notesMonospace: e.target.checked })} />
            {t('notes.monospace')}
          </label>
          {/* An entry's notes: a group's hold no reference (CR-068). */}
          {props.entry && <RefButton target={area} entry={props.entry} field="Notes" value={props.value} onChange={(notes) => props.onChange({ notes })} />}
        </span>
      </div>
      <textarea
        ref={area}
        className={props.monospace ? 'monospace' : undefined}
        wrap={props.monospace ? 'off' : 'soft'}
        aria-label={t('notes')}
        value={props.value}
        onChange={(e) => props.onChange({ notes: e.target.value })}
        rows={5}
      />
      {props.entry && <RefPreview entry={props.entry} field="Notes" text={props.value} />}
    </div>
  )
}

/** The button at the right of the Notes label that opens the larger view (CR-039). */
export function NotesPreviewButton({ onClick }: { onClick: () => void }): ReactNode {
  return (
    <button className="icon-button notes-preview-button" title={t('notes.previewTip')} aria-label={t('notes.preview')} onClick={onClick}>
      <Glyph name="expand" size={13} />
    </button>
  )
}

/** The notes in a large dialog, as the inspector shows them, read-only (CR-039). */
export function NotesPreview(props: { title: string; notes: string; monospace: boolean }): ReactNode {
  // For this view only: the entry keeps its setting.
  const [monospace, setMonospace] = useState(props.monospace)
  const close = (): void => useStore.setState({ modal: null })
  return (
    <Dialog title={props.title ? t('notes.previewTitle', { title: props.title }) : t('notes')} className="preview-dialog notes-preview">
      <div className={`notes-preview-text selectable${monospace ? ' monospace' : ''}`} tabIndex={0}>
        <NotesText text={props.notes} />
      </div>
      <div className="modal-buttons">
        <label className="checkbox">
          <input type="checkbox" checked={monospace} onChange={(e) => setMonospace(e.target.checked)} />
          {t('notes.monospace')}
        </label>
        <span className="spacer" />
        <button className="button primary" onClick={close} autoFocus>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}
