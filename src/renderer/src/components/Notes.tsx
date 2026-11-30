import { t } from '@shared/i18n'
import { useRef, type ReactNode } from 'react'
import { noteParts } from '../kdbx/notes'
import { useStore } from '../store'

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

export function NotesEdit(props: { value: string; monospace: boolean; onChange: (p: { notes?: string; notesMonospace?: boolean }) => void }): ReactNode {
  // Custom data of entries and groups came with KDBX 4.
  const supported = useStore((s) => (s.db?.header.versionMajor ?? 0) >= 4)
  return (
    <div className="field">
      <div className="notes-head">
        <span className="field-label">{t('notes')}</span>
        <label className="checkbox small" title={supported ? t('notes.monospaceTip') : t('notes.kdbx4')}>
          <input type="checkbox" checked={props.monospace} disabled={!supported} onChange={(e) => props.onChange({ notesMonospace: e.target.checked })} />
          {t('notes.monospace')}
        </label>
      </div>
      <textarea
        className={props.monospace ? 'monospace' : undefined}
        wrap={props.monospace ? 'off' : 'soft'}
        aria-label={t('notes')}
        value={props.value}
        onChange={(e) => props.onChange({ notes: e.target.value })}
        rows={5}
      />
    </div>
  )
}
