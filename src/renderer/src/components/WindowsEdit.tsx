import { t } from '@shared/i18n'
import { useState, type ReactNode } from 'react'
import { parseSequence } from '../kdbx/autotype'
import type * as K from '../kdbx/database'
import { patternError } from '../kdbx/windowMatch'
import { Glyph } from './Icons'
import { SequenceInput } from './SequenceEdit'

/** Why a sequence can't be typed, or null. Empty: the entry's. */
function sequenceError(sequence: string): string | null {
  if (!sequence.trim()) return null
  try {
    parseSequence(sequence)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/** Why the associations can't be saved: a pattern that is not a valid regular expression. */
export const windowsBlocked = (windows: K.WindowAssociation[]): string | undefined => windows.map((w) => patternError(w.window)).find((e) => e !== null) ?? undefined

/**
 * The windows an entry is typed into (CR-030): a title pattern, and the sequence to type there.
 * The sequence is the entry's when left empty.
 */
export function WindowsEdit(props: { windows: K.WindowAssociation[]; sequence: string; custom: K.CustomField[]; onChange: (windows: K.WindowAssociation[]) => void }): ReactNode {
  /** The row just added, which gets the cursor. */
  const [added, setAdded] = useState(-1)
  const { windows, onChange } = props
  const change = (i: number, p: Partial<K.WindowAssociation>): void => onChange(windows.map((w, j) => (j === i ? { ...w, ...p } : w)))
  const add = (): void => {
    setAdded(windows.length)
    onChange([...windows, { window: '', sequence: '' }])
  }
  return (
    <div className="field">
      {windows.length > 0 && <div className="field-label">{t('windows.label')}</div>}
      {windows.map((w, i) => {
        const problem = patternError(w.window) ?? sequenceError(w.sequence)
        return (
          <div key={i} className="url-edit window-edit">
            <div className="input-row">
              <input
                type="text"
                aria-label={t('windows.pattern')}
                title={t('windows.patternTip')}
                value={w.window}
                autoFocus={i === added}
                placeholder={t('windows.pattern')}
                spellCheck={false}
                onChange={(e) => change(i, { window: e.target.value })}
              />
              <button className="icon-button remove" title={t('windows.remove')} aria-label={t('windows.remove')} onClick={() => onChange(windows.filter((_, j) => j !== i))}>
                <Glyph name="delete" size={14} />
              </button>
            </div>
            <SequenceInput label={t('autotype.sequence')} value={w.sequence} placeholder={props.sequence} custom={props.custom} onChange={(sequence) => change(i, { sequence })} />
            {problem && <p className="hint error-text">{problem}</p>}
          </div>
        )
      })}
      <button className="button add-row" onClick={add} title={t('windows.patternTip')}>
        <Glyph name="plus" size={12} /> {t('windows.add')}
      </button>
    </div>
  )
}

/** The associations, read only. */
export function ReadWindows({ windows }: { windows: K.WindowAssociation[] }): ReactNode {
  if (!windows.length) return null
  return (
    <div className="field">
      <div className="field-label">{t('windows.label')}</div>
      {windows.map((w, i) => (
        <div key={i} className="field-value window-read">
          <span className="selectable">{w.window}</span>
          {w.sequence && <span className="list-dim monospace">{w.sequence}</span>}
        </div>
      ))}
    </div>
  )
}
