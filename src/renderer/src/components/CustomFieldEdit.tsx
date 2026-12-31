import { t } from '@shared/i18n'
import { useRef, useState, type ReactNode } from 'react'
import type * as K from '../kdbx/database'
import { fieldNameProblem } from '../kdbx/fieldNames'
import { useStore } from '../store'
import { RefButton, RefPreview } from './FieldReference'
import { Glyph } from './Icons'

/** The list of names suggested while renaming a field, shared by every field of the inspector. */
export const FIELD_NAMES_LIST = 'custom-field-names'

const problemText = { standard: 'field.name.standard', taken: 'field.name.taken' } as const

/**
 * One custom field being edited (BUG-017): its name above, edited after a click; the value below, on as
 * many lines as it holds; the lock and the remove button beside it. Removing asks first.
 */
export function CustomFieldEdit(props: {
  /** The entry edited. */
  entry: string
  field: K.CustomField
  /** A name given by the entry's template: shown, not edited. */
  fixedLabel?: string
  /** Names of the entry's other fields. */
  others: string[]
  /** Starts with the name being edited (a field just added). */
  editName?: boolean
  onChange: (p: Partial<K.CustomField>) => void
  onRemove: () => void
  /** By the name: the "exclude from share" tick (CR-077). */
  labelExtra?: ReactNode
}): ReactNode {
  const { field: f, fixedLabel } = props
  const area = useRef<HTMLTextAreaElement>(null)
  const [name, setName] = useState<string | null>(props.editName ? f.key : null)
  const problem = name === null ? null : fieldNameProblem(name, props.others)
  // An empty name is only refused (the previous one stays): no message for it.
  const message = problem && problem !== 'empty' ? t(problemText[problem]) : undefined
  const label = fixedLabel ?? f.key

  const finish = (keep: boolean): void => {
    if (keep && name !== null && !problem) props.onChange({ key: name.trim(), typed: true })
    setName(null)
  }

  const askRemove = (): void => {
    // Nothing to lose: an empty field just added goes at once.
    if (!f.value && props.editName) return props.onRemove()
    useStore.setState({ modal: { type: 'confirm-remove-field', name: label, onConfirm: props.onRemove } })
  }

  return (
    <div className="custom-edit">
      <div className="custom-edit-label">
        {name !== null ? (
          <input
            type="text"
            className={`custom-name${message ? ' invalid' : ''}`}
            aria-label={t('name')}
            list={FIELD_NAMES_LIST}
            autoFocus
            value={name}
            title={message}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => finish(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                finish(true)
              } else if (e.key === 'Escape') {
                // Stops here: Escape would cancel the whole edit.
                e.preventDefault()
                e.stopPropagation()
                finish(false)
              }
            }}
          />
        ) : fixedLabel !== undefined ? (
          <span className="custom-label" title={f.key}>
            {fixedLabel}
          </span>
        ) : (
          <button type="button" className="custom-label renamable" title={t('field.rename')} onClick={() => setName(f.key)}>
            {f.key || t('name')}
          </button>
        )}
        {name === null && props.labelExtra}
        {message && <span className="custom-name-problem">{message}</span>}
      </div>
      <div className="custom-edit-value">
        <div className="field-box two">
          <textarea
            ref={area}
            rows={1}
            spellCheck={false}
            className={f.protected ? 'concealed' : undefined}
            placeholder={t('inspector.value')}
            aria-label={label}
            value={f.value}
            onChange={(e) => props.onChange({ value: e.target.value })}
          />
          <span className="field-box-buttons">
            <RefButton target={area} entry={props.entry} field={f.key} value={f.value} onChange={(value) => props.onChange({ value })} />
            {/* A toggle: locked, the value is protected in memory and hidden. */}
            <button
              className={`icon-button toggle${f.protected ? ' on' : ''}`}
              aria-pressed={f.protected}
              title={f.protected ? t('inspector.protectedTip') : t('inspector.protect')}
              aria-label={t('inspector.protect')}
              onClick={() => props.onChange({ protected: !f.protected })}
            >
              <Glyph name={f.protected ? 'lock' : 'lock-open'} size={16} />
            </button>
          </span>
        </div>
        <button className="icon-button remove" title={t('inspector.removeField')} aria-label={t('inspector.removeField')} onClick={askRemove}>
          <Glyph name="delete" size={14} />
        </button>
      </div>
      <RefPreview entry={props.entry} field={f.key} text={f.value} hidden={f.protected} />
    </div>
  )
}

/** Names of the database's custom fields, offered while renaming one. */
export function FieldNamesList({ names }: { names: string[] }): ReactNode {
  return (
    <datalist id={FIELD_NAMES_LIST}>
      {names.map((n) => (
        <option key={n} value={n} />
      ))}
    </datalist>
  )
}
