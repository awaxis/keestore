import { t } from '@shared/i18n'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import * as Q from '../kdbx/search'
import { draftTags, insertTags, parseTags, spelled, suggestTags } from '../kdbx/tags'
import { useStore } from '../store'
import { Glyph } from './Icons'

interface Typing {
  chips: string[]
  /** Where the text being typed goes among the chips. */
  at: number
  text: string
}

const key = (tags: string[]): string => JSON.stringify(tags)
const fresh = (tags: string[]): Typing => ({ chips: tags, at: tags.length, text: '' })

/**
 * The Tags field of an entry being edited (CR-028): a chip per tag, with × to remove it and a click to edit it,
 * and a text where a comma or Enter makes a chip. While typing, a list offers the database's tags.
 * The draft always holds what is typed too, so saving keeps it.
 */
export function TagsEdit({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }): ReactNode {
  const db = useStore((s) => s.db)
  const rev = useStore((s) => s.rev)
  const known = useMemo(() => (db ? Q.allTags(db).map((c) => c.tag) : []), [db, rev])
  const [typing, setTyping] = useState(() => fresh(tags))
  const [listOpen, setListOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const field = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)

  // The draft changed some other way (a passkey removed, a version restored): start again from it.
  useEffect(() => {
    if (key(tags) !== key(draftTags(typing.chips, typing.at, typing.text, known))) setTyping(fresh(tags))
  }, [tags])

  const update = (next: Typing): void => {
    setTyping(next)
    const out = draftTags(next.chips, next.at, next.text, known)
    if (key(out) !== key(tags)) onChange(out)
  }
  /** Makes chips of the text. */
  const fold = (s: Typing): Typing => {
    const { chips, at } = insertTags(
      s.chips,
      s.at,
      parseTags(s.text).map((tag) => spelled(known, tag))
    )
    return { chips, at, text: '' }
  }
  /** Makes chips of the text, and moves the text to the end. */
  const done = (s: Typing): Typing => {
    const f = fold(s)
    return { ...f, at: f.chips.length }
  }
  const suggestions = listOpen ? suggestTags(known, typing.chips, typing.text) : []

  const type = (value: string): void => {
    const parts = value.split(',')
    const last = parts.pop() ?? ''
    // A comma makes chips of what is before it.
    const next = parts.length ? { ...fold({ ...typing, text: parts.join(',') }), text: last.trimStart() } : { ...typing, text: value }
    update(next)
    setListOpen(next.text.trim() !== '')
    setActive(-1)
  }
  const choose = (tag: string): void => {
    update(done({ ...typing, text: tag }))
    setListOpen(false)
    setActive(-1)
  }
  const remove = (i: number): void => {
    const chips = typing.chips.filter((_, j) => j !== i)
    update({ ...typing, chips, at: i < typing.at ? typing.at - 1 : typing.at })
  }
  /** Puts a chip back in the text, at its place. */
  const edit = (i: number): void => {
    const s = fold(typing)
    const index = i < typing.at ? i : i + (s.chips.length - typing.chips.length)
    const tag = s.chips[index]
    if (tag === undefined) return
    update({ chips: s.chips.filter((_, j) => j !== index), at: index, text: tag })
    setListOpen(false)
    requestAnimationFrame(() => {
      const el = input.current
      el?.focus()
      el?.setSelectionRange(tag.length, tag.length)
    })
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!listOpen) return setListOpen(true)
      const n = suggestions.length
      if (n) setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % n : (a <= 0 ? n : a) - 1))
    } else if (e.key === 'Enter') {
      if (active >= 0 && suggestions[active]) {
        e.preventDefault()
        choose(suggestions[active])
      } else if (typing.text.trim()) {
        e.preventDefault()
        update(done(typing))
        setListOpen(false)
      }
    } else if (e.key === 'Escape' && suggestions.length) {
      // Esc closes the list, and doesn't also cancel the edit.
      e.preventDefault()
      e.stopPropagation()
      setListOpen(false)
      setActive(-1)
    } else if (e.key === 'Backspace' && !typing.text && e.currentTarget.selectionStart === 0 && typing.at > 0) {
      e.preventDefault()
      edit(typing.at - 1)
    }
  }

  const chip = (tag: string, i: number): ReactNode => (
    <span key={tag.toLowerCase()} className="tag tag-chip">
      <button className="tag-chip-text" title={t('tags.edit')} onMouseDown={(e) => e.preventDefault()} onClick={() => edit(i)}>
        {tag}
      </button>
      <button className="tag-chip-remove" title={t('tags.remove', { tag })} aria-label={t('tags.remove', { tag })} onMouseDown={(e) => e.preventDefault()} onClick={() => remove(i)}>
        <Glyph name="close" size={10} />
      </button>
    </span>
  )
  const inMiddle = typing.at < typing.chips.length

  return (
    <div className="field">
      <div className="field-label">{t('tags')}</div>
      <div className="tags-field" ref={field} onMouseDown={(e) => e.target === field.current && (e.preventDefault(), input.current?.focus())}>
        {typing.chips.slice(0, typing.at).map((tag, i) => chip(tag, i))}
        <input
          ref={input}
          type="text"
          className="tags-input"
          style={inMiddle ? { width: `${typing.text.length + 2}ch`, flex: 'none' } : undefined}
          value={typing.text}
          placeholder={typing.chips.length ? undefined : t('tags.placeholder')}
          onChange={(e) => type(e.target.value)}
          onKeyDown={onKey}
          onBlur={() => {
            if (typing.text.trim() || typing.at < typing.chips.length) update(done(typing))
            setListOpen(false)
            setActive(-1)
          }}
          spellCheck={false}
          aria-label={t('tags')}
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls="tags-suggestions"
          aria-activedescendant={active >= 0 ? `tags-suggestion-${active}` : undefined}
        />
        {typing.chips.slice(typing.at).map((tag, i) => chip(tag, typing.at + i))}
      </div>
      {suggestions.length > 0 && <Suggestions anchor={field} items={suggestions} active={active} onChoose={choose} />}
    </div>
  )
}

const ROW = 24
const MAX_HEIGHT = 200

/** The list of tags, placed against the window: under the field, or above it when there is no room below. */
function Suggestions(props: { anchor: RefObject<HTMLDivElement | null>; items: string[]; active: number; onChoose: (tag: string) => void }): ReactNode {
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = (): void => {
      const r = props.anchor.current?.getBoundingClientRect()
      if (!r) return
      const height = Math.min(MAX_HEIGHT, props.items.length * ROW + 8)
      const below = window.innerHeight - r.bottom - 8
      const above = r.top - 8
      const up = below < height && above > below
      setStyle({
        left: Math.max(8, Math.min(r.left, window.innerWidth - r.width - 8)),
        width: r.width,
        maxHeight: Math.min(MAX_HEIGHT, up ? above : below),
        ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 })
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [props.anchor, props.items.length])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [props.active])
  return (
    <div className="tags-suggestions" id="tags-suggestions" role="listbox" ref={list} style={style}>
      {props.items.map((tag, i) => (
        <div
          key={tag.toLowerCase()}
          id={`tags-suggestion-${i}`}
          className={`tags-suggestion${i === props.active ? ' active' : ''}`}
          role="option"
          aria-selected={i === props.active}
          // The field keeps the focus.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onChoose(tag)}
        >
          {tag}
        </div>
      ))}
    </div>
  )
}
