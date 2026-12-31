/**
 * CR-068, while editing: the button by a field that inserts a reference to another entry's field, its dialog, and the
 * value the references of a field bring.
 */
import { t } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { MadeRef, RefField, RefSource, TextView } from '@shared/engine'
import { hasReference } from '../kdbx/fieldRefs'
import { useStore } from '../store'
import { useVault, vaultRequest } from '../vaultLink'
import { Glyph } from './Icons'
import { Dialog } from './Modals'
import { fieldLabel } from './ShareExclude'

export const REF_FIELDS: readonly RefField[] = ['Title', 'UserName', 'Password', 'URL', 'Notes']
export const isRefField = (key: string): key is RefField => (REF_FIELDS as readonly string[]).includes(key)

type Input = HTMLInputElement | HTMLTextAreaElement

/**
 * Inserts at the cursor of the field, in place of what is selected there. `replace`, for a password: its whole text,
 * which a reference among other characters would only break.
 */
export function RefButton(props: { target: RefObject<Input | null>; entry: string; field: string; value: string; onChange: (v: string) => void; replace?: boolean }): ReactNode {
  const open = (): void => {
    const el = props.target.current
    const { value } = props
    const from = props.replace ? 0 : (el?.selectionStart ?? value.length)
    const to = props.replace ? value.length : (el?.selectionEnd ?? value.length)
    const onInsert = (text: string): void => {
      props.onChange(value.slice(0, from) + text + value.slice(to))
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(from + text.length, from + text.length)
      })
    }
    useStore.setState({ modal: { type: 'insert-reference', entry: props.entry, field: isRefField(props.field) ? props.field : 'Password', onInsert } })
  }
  return (
    <button type="button" className="icon-button" title={t('ref.insertTip')} aria-label={t('ref.insertTip')} onClick={open}>
      <Glyph name="reference" size={14} />
    </button>
  )
}

/** Below a field being edited: the value its references bring. `hidden`: the field is a secret itself. */
export function RefPreview(props: { entry: string; field: string; text: string; hidden?: boolean }): ReactNode {
  const doc = useStore((s) => s.docId)
  const refers = hasReference(props.text)
  const answer = useVault<TextView>(doc && refers ? { action: 'refPreview', doc, entry: props.entry, field: props.field, text: props.text } : null)
  // The previous value stays until the next one comes, so typing doesn't make the line flicker.
  const last = useRef<TextView | undefined>(undefined)
  useEffect(() => {
    if (answer || !refers) last.current = answer
  }, [answer, refers])
  const view = refers ? (answer ?? last.current) : undefined
  if (!view) return null
  if (view.ref === 'unresolved') {
    return (
      <p className="ref-preview unresolved" title={t('ref.unresolvedTip')}>
        <Glyph name="warning" size={11} /> {t('ref.unresolved')}
      </p>
    )
  }
  return (
    <p className="ref-preview">
      <Glyph name="reference" size={11} /> <span>{!view.filled ? t('none') : view.hidden || props.hidden ? '••••••••••••' : view.value}</span>
    </p>
  )
}

/** For the filter: no accents, no capitals. */
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** More rows than this are found with the filter. */
const MAX_ROWS = 300

const problemText = { several: 'ref.several', empty: 'ref.empty', unusable: 'ref.unusable' } as const

const close = (): void => useStore.setState({ modal: null })

export function InsertReference(props: { entry: string; field: RefField; onInsert: (text: string) => void }): ReactNode {
  const doc = useStore((s) => s.docId)
  const sources = useVault<RefSource[]>(doc ? { action: 'refSources', doc, except: props.entry } : null)
  const [filter, setFilter] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [field, setField] = useState<RefField>(props.field)
  const [by, setBy] = useState<RefField | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const texts = useMemo(() => (sources ?? []).map((s) => plain([s.title, s.userName, s.url, s.notes, s.groupPath].join('\n'))), [sources])
  const words = plain(filter).split(/\s+/).filter(Boolean)
  // By group, in the database's order: a group's entries follow each other there.
  const found = (sources ?? []).filter((_, i) => words.every((w) => texts[i].includes(w)))
  const rows = found.slice(0, MAX_ROWS)
  const shown = rows.some((s) => s.id === chosen) ? chosen : null
  const made = useVault<MadeRef>(doc && shown ? { action: 'refMake', doc, entry: shown, field, by, confirmed: false } : null)
  const ready = !!made && (made.text !== '' || made.secret)

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [shown])

  const insert = async (entry: string | null = shown): Promise<void> => {
    if (!doc || !entry) return
    // Asked again: a double-click chooses and inserts, and a secret is given only now.
    const r = await vaultRequest({ action: 'refMake', doc, entry, field, by, confirmed: true })
    const text = r.ok ? (r.value as MadeRef).text : ''
    if (!text || useStore.getState().modal?.type !== 'insert-reference') return
    close()
    props.onInsert(text)
  }
  const move = (step: number): void => {
    if (!rows.length) return
    const at = rows.findIndex((s) => s.id === shown)
    setChosen(rows[Math.min(rows.length - 1, Math.max(0, at + step))].id)
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') move(e.key === 'ArrowDown' ? 1 : -1)
    else if (e.key === 'Enter') void insert()
    else return
    e.preventDefault()
  }

  return (
    <Dialog title={t('ref.insert')} icon="reference" className="insert-reference">
      <input type="search" autoFocus placeholder={t('ref.filter')} aria-label={t('ref.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={onKey} spellCheck={false} />
      <div className="ref-table">
        <div className="ref-row ref-head" aria-hidden>
          <span>{t('title')}</span>
          <span>{t('username')}</span>
          <span>{t('history.url')}</span>
          <span>{t('notes')}</span>
        </div>
        <div className="ref-list" role="listbox" aria-label={t('ref.entries')} tabIndex={0} ref={list} onKeyDown={onKey}>
          {rows.map((s, i) => (
            <div key={s.id} role="presentation">
              {(i === 0 || rows[i - 1].groupPath !== s.groupPath) && <div className="ref-group">{s.groupPath}</div>}
              <div
                role="option"
                aria-selected={s.id === shown}
                className={`ref-row${s.id === shown ? ' selected' : ''}`}
                onClick={() => setChosen(s.id)}
                onDoubleClick={() => (setChosen(s.id), void insert(s.id))}
              >
                <span>{s.title || t('untitled')}</span>
                <span>{s.userName}</span>
                <span>{s.url}</span>
                <span>{s.notes}</span>
              </div>
            </div>
          ))}
          {sources && !rows.length && <div className="empty-note">{t('ref.noEntry')}</div>}
          {found.length > rows.length && <div className="empty-note">{t('ref.more', { n: found.length - rows.length })}</div>}
        </div>
      </div>
      <div className="ref-choices">
        <label className="field">
          <div className="field-label">{t('ref.field')}</div>
          <select value={field} onChange={(e) => setField(e.target.value as RefField)}>
            {REF_FIELDS.map((f) => (
              <option key={f} value={f}>
                {fieldLabel(f)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <div className="field-label">{t('ref.by')}</div>
          <select value={by ?? ''} onChange={(e) => setBy((e.target.value || null) as RefField | null)}>
            <option value="">{t('ref.byUuid')}</option>
            {REF_FIELDS.map((f) => (
              <option key={f} value={f}>
                {fieldLabel(f)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {/* Always there: the dialog keeps its height. */}
      <div className="ref-result" aria-live="polite">
        <code>{made?.text}</code>
        {made?.problem && <p className={`hint${made.problem === 'several' ? ' warning' : ''}`}>{t(problemText[made.problem])}</p>}
        {made?.secret && <p className="hint warning">{t('ref.secret')}</p>}
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="button" className="button primary" disabled={!ready} onClick={() => void insert()}>
          {t('ref.insertButton')}
        </button>
      </div>
    </Dialog>
  )
}
