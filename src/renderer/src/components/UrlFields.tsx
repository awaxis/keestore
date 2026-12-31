import { t } from '@shared/i18n'
import { useRef, useState, type ReactNode } from 'react'
import type * as K from '../kdbx/database'
import { hasReference } from '../kdbx/fieldRefs'
import { addUrl, urlProblem } from '../kdbx/urls'
import { updateDraft } from '../store'
import { RefButton, RefPreview } from './FieldReference'
import { Glyph } from './Icons'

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
        // One that comes from another entry is checked there.
        const problem = hasReference(f.value) ? null : urlProblem(f.value)
        const change = (value: string): void => set(draft.custom.map((x) => (x === f ? { ...f, value } : x)))
        return (
          <div key={f.key} className="url-edit">
            <div className="input-row">
              <div className="field-box one">
                <input
                  ref={(el) => void inputs.current.set(f.key, el)}
                  type="text"
                  aria-label={t('urls.label')}
                  value={f.value}
                  autoFocus={f.key === added}
                  placeholder="https://"
                  spellCheck={false}
                  onChange={(e) => change(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !f.value.trim()) return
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
