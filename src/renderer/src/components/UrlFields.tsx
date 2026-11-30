import { t } from '@shared/i18n'
import { useState, type ReactNode } from 'react'
import type * as K from '../kdbx/database'
import { addUrl, urlProblem } from '../kdbx/urls'
import { updateDraft } from '../store'
import { Glyph } from './Icons'

/** The additional URLs of the entry being edited. */
export function UrlsEdit({ draft }: { draft: K.EntryDraft }): ReactNode {
  /** The name of the URL just added, which gets the cursor. */
  const [added, setAdded] = useState('')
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
        const problem = urlProblem(f.value)
        return (
          <div key={f.key} className="url-edit">
            <div className="input-row">
              <input
                type="text"
                aria-label={t('urls.label')}
                value={f.value}
                autoFocus={f.key === added}
                placeholder="https://"
                spellCheck={false}
                onChange={(e) => set(draft.custom.map((x) => (x === f ? { ...f, value: e.target.value } : x)))}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing || !f.value.trim()) return
                  e.preventDefault()
                  add()
                }}
              />
              <button className="icon-button" title={t('urls.remove')} aria-label={t('urls.remove')} onClick={() => set(draft.custom.filter((x) => x !== f))}>
                <Glyph name="minus" size={14} />
              </button>
            </div>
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
