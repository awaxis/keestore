import { t } from '@shared/i18n'
import { useRef, useState, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import type * as K from '../kdbx/database'
import { hasReference } from '../kdbx/fieldRefs'
import { addUrl, completeUrl, isBareStart, URL_START, urlProblem } from '../kdbx/urls'
import { updateDraft } from '../store'
import { RefButton, RefPreview } from './FieldReference'
import { Glyph } from './Icons'

type UrlInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'onBlur' | 'placeholder' | 'spellCheck'> & {
  ref?: Ref<HTMLInputElement>
  value: string
  onChange: (value: string) => void
}

/** A URL being typed: `https://` comes by itself with the first character, or with the right arrow in an empty field. */
export function UrlInput({ value, onChange, onKeyDown, ...rest }: UrlInputProps): ReactNode {
  return (
    <input
      {...rest}
      type="text"
      value={value}
      placeholder={URL_START}
      spellCheck={false}
      onChange={(e) => {
        const text = e.target.value
        const { data, isComposing } = e.nativeEvent as InputEvent
        // Started: typed or pasted in an empty field, or over all its text. Not what is left of a text cut down.
        onChange(isComposing ? text : completeUrl(text, !value || data === text))
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' && !value && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          e.preventDefault()
          onChange(URL_START)
        } else onKeyDown?.(e)
      }}
      onBlur={() => isBareStart(value) && onChange('')}
    />
  )
}

/** The additional URLs of the entry being edited. */
export function UrlsEdit({ draft, entry }: { draft: K.EntryDraft; entry: string }): ReactNode {
  /** The name of the URL just added, which gets the cursor. */
  const [added, setAdded] = useState('')
  const inputs = useRef(new Map<string, HTMLInputElement | null>())
  const set = (custom: K.CustomField[]): void => updateDraft<K.EntryDraft>({ custom })
  const add = (): void => {
    const custom = addUrl(draft.custom)
    setAdded(custom[custom.length - 1].key)
    set(custom)
  }
  const urls = draft.custom.filter((f) => f.url)

  return (
    <div className="field">
      {urls.length > 0 && <div className="field-label">{t('urls.label')}</div>}
      {urls.map((f) => {
        // One that comes from another entry is checked there; one just started, once it says more.
        const problem = hasReference(f.value) || isBareStart(f.value) ? null : urlProblem(f.value)
        const change = (value: string): void => set(draft.custom.map((x) => (x === f ? { ...f, value } : x)))
        return (
          <div key={f.key} className="url-edit">
            <div className="input-row">
              <div className="field-box one">
                <UrlInput
                  ref={(el) => void inputs.current.set(f.key, el)}
                  aria-label={t('urls.label')}
                  value={f.value}
                  autoFocus={f.key === added}
                  onChange={change}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !f.value.trim() || isBareStart(f.value)) return
                    e.preventDefault()
                    add()
                  }}
                />
                <span className="field-box-buttons">
                  <RefButton target={{ get current() { return inputs.current.get(f.key) ?? null } }} entry={entry} field="URL" value={f.value} onChange={change} />
                </span>
              </div>
              <button className="icon-button remove" title={t('urls.remove')} aria-label={t('urls.remove')} onClick={() => set(draft.custom.filter((x) => x !== f))}>
                <Glyph name="delete" size={14} />
              </button>
            </div>
            <RefPreview entry={entry} field={f.key} text={f.value} />
            {problem && <p className="hint">{t(problem === 'wildcard' ? 'urls.wildcard' : 'urls.invalid')}</p>}
          </div>
        )
      })}
      <button className="button add-row" onClick={add}>
        <Glyph name="plus" size={12} /> {t('urls.add')}
      </button>
    </div>
  )
}
