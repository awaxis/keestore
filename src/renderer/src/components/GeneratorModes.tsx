/** The generator's Passphrase and Pattern options (CR-094). */
import { t } from '@shared/i18n'
import {
  defaultPassphrase,
  defaultPattern,
  PASSPHRASE_MAX_WORDS,
  PASSPHRASE_MIN_WORDS,
  PATTERN_TEXT_MAX,
  SEPARATOR_MAX,
  type ContextMenuItem,
  type PassphraseOptions,
  type PatternOptions,
  type WordCase
} from '@shared/api'
import { BUILT_IN_WORDS, type WordListInfo } from '@shared/wordLists'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PATTERN_MAX_LENGTH, type PatternProblem } from '../kdbx/pattern'
import { errorMessage } from '../store'
import { forgetWordList } from '../wordLists'
import { Glyph } from './Icons'

const CASES = [
  ['lower', 'gen.case.lower'],
  ['upper', 'gen.case.upper'],
  ['title', 'gen.case.title'],
  ['mixed', 'gen.case.mixed']
] as const satisfies readonly (readonly [WordCase, string])[]

/** `missing`: the chosen list isn't on this computer. */
export function PassphraseEdit(props: { value: PassphraseOptions | undefined; missing: boolean; onChange: (v: PassphraseOptions) => void }): ReactNode {
  const value = props.value ?? defaultPassphrase
  const set = (patch: Partial<PassphraseOptions>): void => props.onChange({ ...value, ...patch })
  const [lists, setLists] = useState<WordListInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.keestore.wordLists().then((l) => live && setLists(l), () => live && setLists([]))
    return () => {
      live = false
    }
  }, [])

  const add = async (): Promise<void> => {
    setError(null)
    try {
      const list = await window.keestore.addWordList()
      if (!list) return
      setLists(await window.keestore.wordLists())
      set({ list: list.id, listName: list.name })
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  const remove = async (): Promise<void> => {
    setError(null)
    setLists(await window.keestore.removeWordList(value.list))
    forgetWordList(value.list)
    set({ list: BUILT_IN_WORDS, listName: '' })
  }
  const known = !!lists?.some((l) => l.id === value.list)

  return (
    <>
      <label className="field">
        <div className="field-label">{t('gen.words', { n: value.words })}</div>
        <input type="range" min={PASSPHRASE_MIN_WORDS} max={PASSPHRASE_MAX_WORDS} value={value.words} onChange={(e) => set({ words: Number(e.target.value) })} />
      </label>
      <div className="gen-pair">
        <label className="field">
          {/* A space can't be seen in the field. */}
          <div className="field-label">{t(value.separator === ' ' ? 'gen.separatorSpace' : value.separator ? 'gen.separator' : 'gen.separatorNone')}</div>
          <input type="text" className="monospace" value={value.separator} maxLength={SEPARATOR_MAX} spellCheck={false} onChange={(e) => set({ separator: e.target.value })} />
        </label>
        <label className="field">
          <div className="field-label">{t('gen.case')}</div>
          <select value={value.wordCase} onChange={(e) => set({ wordCase: e.target.value as WordCase })}>
            {CASES.map(([c, label]) => (
              <option key={c} value={c}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="field">
        <div className="field-label">{t('gen.wordList')}</div>
        <div className="input-row">
          <select
            aria-label={t('gen.wordList')}
            value={value.list}
            onChange={(e) => {
              setError(null)
              set({ list: e.target.value, listName: lists?.find((l) => l.id === e.target.value)?.name ?? '' })
            }}
          >
            <option value={BUILT_IN_WORDS}>{t('gen.wordListBuiltIn')}</option>
            {lists?.map((l) => (
              <option key={l.id} value={l.id}>
                {t('gen.wordListOf', { name: l.name, n: l.count })}
              </option>
            ))}
            {value.list !== BUILT_IN_WORDS && !known && <option value={value.list}>{value.listName || t('untitled')}</option>}
          </select>
          <button type="button" className="icon-button" title={t('gen.wordListAdd')} aria-label={t('gen.wordListAdd')} onClick={() => void add()}>
            <Glyph name="plus" size={14} />
          </button>
          {known && (
            <button type="button" className="icon-button remove" title={t('gen.wordListRemove')} aria-label={t('gen.wordListRemove')} onClick={() => void remove()}>
              <Glyph name="delete" size={14} />
            </button>
          )}
        </div>
        {error && <div className="error">{error}</div>}
        {props.missing && <p className="hint warning">{t('gen.wordListMissing', { name: value.listName || t('untitled') })}</p>}
      </div>
    </>
  )
}

const problemText = (p: PatternProblem): string => {
  if (p.kind === 'unknown') return p.char === ' ' ? t('gen.pattern.space') : t('gen.pattern.unknown', { char: p.char })
  if (p.kind === 'long') return t('gen.pattern.long', { max: PATTERN_MAX_LENGTH })
  return p.kind === 'set' ? t('gen.pattern.set') : t('gen.pattern.repeat', { times: '{4}' })
}

/** An id of the menu that replaces the whole pattern. */
const WHOLE = 'whole:'

function menu(): ContextMenuItem[] {
  const item = (text: string, hint: string): ContextMenuItem => ({ id: text, label: `${text}  —  ${hint}` })
  const example = (text: string, name: string): ContextMenuItem => ({ id: WHOLE + text, label: `${name}  —  ${text}` })
  return [
    {
      label: t('gen.pattern.letters'),
      submenu: [
        item('l', 'a–z'),
        item('u', 'A–Z'),
        item('L', 'A–Z a–z'),
        { type: 'separator' },
        item('v', t('gen.pattern.vowels', { set: 'aeiou' })),
        item('Z', t('gen.pattern.vowels', { set: 'AEIOU' })),
        item('V', t('gen.pattern.vowels', { set: 'AEIOU aeiou' })),
        { type: 'separator' },
        item('c', t('gen.pattern.consonants', { set: 'a–z' })),
        item('z', t('gen.pattern.consonants', { set: 'A–Z' })),
        item('C', t('gen.pattern.consonants', { set: 'A–Z a–z' }))
      ]
    },
    {
      label: t('gen.pattern.digits'),
      submenu: [item('d', '0–9'), item('a', 'a–z 0–9'), item('U', 'A–Z 0–9'), item('A', 'A–Z a–z 0–9'), { type: 'separator' }, item('h', '0–9 a–f'), item('H', '0–9 A–F')]
    },
    {
      label: t('gen.pattern.symbols'),
      submenu: [
        item('p', ',.;:'),
        item('b', '()[]{}<>'),
        item('s', t('gen.pattern.special')),
        item('S', t('gen.pattern.ascii')),
        item('x', t('gen.pattern.latin'))
      ]
    },
    { type: 'separator' },
    item('{4}', t('gen.pattern.times')),
    item('\\-', t('gen.pattern.asIs')),
    item('[dp]', t('gen.pattern.oneOf')),
    item('[u^\\O]', t('gen.pattern.except')),
    { type: 'separator' },
    {
      label: t('gen.pattern.examples'),
      submenu: [
        example(defaultPattern.text, t('gen.pattern.fourParts')),
        example('Cvcvc\\-Cvcvc\\-Cvcvc\\-d{4}', t('gen.pattern.readable')),
        example('H{32}', t('gen.pattern.hexKey', { n: 128 })),
        example('H{64}', t('gen.pattern.hexKey', { n: 256 })),
        example('H\\2\\-HH\\-HH\\-HH\\-HH\\-HH', t('gen.pattern.mac'))
      ]
    }
  ]
}

export function PatternEdit(props: { value: PatternOptions | undefined; problem?: PatternProblem; onChange: (v: PatternOptions) => void }): ReactNode {
  const value = props.value ?? defaultPattern
  const input = useRef<HTMLInputElement>(null)
  const insert = async (): Promise<void> => {
    const chosen = await window.keestore.showContextMenu(menu())
    const el = input.current
    if (!chosen || !el) return
    const whole = chosen.startsWith(WHOLE)
    const text = whole ? chosen.slice(WHOLE.length) : chosen
    const from = whole ? 0 : (el.selectionStart ?? el.value.length)
    const to = whole ? el.value.length : (el.selectionEnd ?? from)
    props.onChange({ ...value, text: (el.value.slice(0, from) + text + el.value.slice(to)).slice(0, PATTERN_TEXT_MAX) })
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(from + text.length, from + text.length)
    })
  }
  return (
    <>
      <div className="field">
        <div className="field-label">{t('gen.pattern')}</div>
        <div className="field-box one">
          <input ref={input} type="text" className="monospace" aria-label={t('gen.pattern')} value={value.text} maxLength={PATTERN_TEXT_MAX} spellCheck={false} onChange={(e) => props.onChange({ ...value, text: e.target.value })} />
          <span className="field-box-buttons">
            <button type="button" className="icon-button" title={t('gen.pattern.insert')} aria-label={t('gen.pattern.insert')} onClick={() => void insert()}>
              <Glyph name="options" size={14} />
            </button>
          </span>
        </div>
        {props.problem ? <div className="error">{problemText(props.problem)}</div> : <p className="hint">{t('gen.pattern.hint', { times: '{4}' })}</p>}
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={value.shuffle} onChange={(e) => props.onChange({ ...value, shuffle: e.target.checked })} />
        {t('gen.pattern.shuffle')}
      </label>
    </>
  )
}
