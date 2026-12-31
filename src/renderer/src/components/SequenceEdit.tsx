import { t } from '@shared/i18n'
import type { ContextMenuItem } from '@shared/api'
import { useRef, type ReactNode } from 'react'
import type { CustomField } from '../kdbx/database'
import { isTotpField } from '../kdbx/totp'
import { Glyph } from './Icons'

/** Custom fields a sequence can name. */
const named = (custom: CustomField[]): string[] => [
  ...new Set(custom.filter((f) => !f.url && !isTotpField(f.key)).map((f) => f.key.trim()).filter((key) => key && !key.includes('}')))
]

function placeholders(custom: CustomField[]): ContextMenuItem[] {
  const item = (text: string, hint: string): ContextMenuItem => ({ id: text, label: `${text}  —  ${hint}` })
  const names = named(custom)
  return [
    item('{USERNAME}', t('username')),
    item('{PASSWORD}', t('password')),
    item('{TOTP}', t('autotype.hintTotp')),
    item('{URL}', t('history.url')),
    item('{TITLE}', t('title')),
    ...(names.length ? [{ label: t('search.custom'), submenu: names.map((key) => ({ id: `{S:${key}}`, label: `{S:${key}}` })) }] : []),
    { type: 'separator' },
    {
      label: t('autotype.keys'),
      submenu: [
        item('{TAB}', t('autotype.hintTab')),
        item('{TAB 3}', t('autotype.hintTimes')),
        item('{ENTER}', t('autotype.hintEnter')),
        item('{SPACE}', t('autotype.hintSpace')),
        item('{BACKSPACE}', t('autotype.hintBackspace')),
        item('{UP}', t('autotype.hintUp')),
        item('{DOWN}', t('autotype.hintDown')),
        item('{LEFT}', t('autotype.hintLeft')),
        item('{RIGHT}', t('autotype.hintRight'))
      ]
    },
    item('{DELAY 500}', t('autotype.hintDelay')),
    {
      label: t('autotype.characters'),
      submenu: [...'+^%~(){}'].map((c) => item(`{${c}}`, c))
    }
  ]
}

/** A sequence input, with a button that lists what can be put in it and adds it where the caret is. */
export function SequenceInput(props: { label: string; value: string; placeholder: string; custom?: CustomField[]; onChange: (v: string) => void }): ReactNode {
  const input = useRef<HTMLInputElement>(null)
  const insert = async (): Promise<void> => {
    const chosen = await window.keestore.showContextMenu(placeholders(props.custom ?? []))
    const el = input.current
    if (!chosen || !el) return
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? start
    props.onChange(el.value.slice(0, start) + chosen + el.value.slice(end))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + chosen.length, start + chosen.length)
    })
  }
  return (
    <div className="field-box one">
      <input ref={input} type="text" value={props.value} placeholder={props.placeholder} onChange={(e) => props.onChange(e.target.value)} spellCheck={false} aria-label={props.label} />
      <span className="field-box-buttons">
        <button className="icon-button" title={t('autotype.insert')} aria-label={t('autotype.insert')} onClick={() => void insert()}>
          <Glyph name="options" size={14} />
        </button>
      </span>
    </div>
  )
}

/** The sequence of an entry or a group. */
export function SequenceEdit(props: { label: string; value: string; inherited: string; custom?: CustomField[]; onChange: (v: string) => void }): ReactNode {
  return (
    <div className="field">
      <div className="field-label">{props.label}</div>
      <SequenceInput label={props.label} value={props.value} placeholder={props.inherited} custom={props.custom} onChange={props.onChange} />
    </div>
  )
}
