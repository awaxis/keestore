import { useEffect, useRef, type ReactNode } from 'react'
import * as Q from '../kdbx/search'
import { recordSearch, setSearch, setSearchOptions, togglePinnedSearch, useStore } from '../store'
import { Glyph } from './Icons'

/** Dispatched by Find (⌘F / Ctrl+F) to focus the search field. */
export const focusSearchEvent = 'keestore:focus-search'

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

const FIELDS: [keyof Q.SearchFields, string][] = [
  ['title', 'Title'],
  ['username', 'Username'],
  ['url', 'Website'],
  ['notes', 'Notes'],
  ['custom', 'Custom fields'],
  ['tags', 'Tags']
]

const OPTIONS: [Exclude<keyof Q.SearchOptions, 'fields'>, string][] = [
  ['caseSensitive', 'Case-sensitive'],
  ['regex', 'Regular expression'],
  ['protectedFields', 'Passwords and protected fields'],
  ['history', 'History'],
  ['groupOnly', 'Selected group only']
]

function Check(props: { label: string; checked: boolean; onChange: (on: boolean) => void }): ReactNode {
  return (
    <label className="checkbox small">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  )
}

/** The search field, in the toolbar (or above the entry list when the toolbar is hidden). The magnifier opens the options; the pin saves the search. */
export function SearchBox({ inToolbar = false }: { inToolbar?: boolean }): ReactNode {
  const { db, search, searchOptions: o, searchPanelOpen } = useStore()
  useStore((s) => s.rev) // pinned state lives in the database
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onFocus = (): void => inputRef.current?.select()
    window.addEventListener(focusSearchEvent, onFocus)
    return () => window.removeEventListener(focusSearchEvent, onFocus)
  }, [])

  // In the toolbar the options are a popover: a click anywhere else closes it.
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!inToolbar || !searchPanelOpen) return
    const onDown = (e: PointerEvent): void => {
      if (!boxRef.current?.contains(e.target as Node)) useStore.setState({ searchPanelOpen: false })
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [inToolbar, searchPanelOpen])

  const query = search.trim()
  const pinned = !!db && !!query && Q.isPinned(db, query)
  const error = search ? Q.queryError(search, o) : null
  const customized = !Q.sameOptions(o, Q.defaultSearchOptions)
  const togglePanel = (): void => useStore.setState({ searchPanelOpen: !searchPanelOpen })

  return (
    <div
      ref={boxRef}
      className={`list-search${inToolbar ? ' in-toolbar' : ''}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !searchPanelOpen) return
        e.preventDefault()
        e.stopPropagation() // Escape closes the options, and doesn't also cancel an edit
        useStore.setState({ searchPanelOpen: false })
      }}
    >
      <div className={`search-field${error ? ' invalid' : ''}`} title={error ?? undefined}>
        <button
          className={`search-options-button${searchPanelOpen ? ' open' : ''}${customized ? ' customized' : ''}`}
          title="Search options"
          aria-expanded={searchPanelOpen}
          onClick={togglePanel}
        >
          <Glyph name="search" size={14} />
          <Glyph name="chevron" size={8} />
        </button>
        <input
          ref={inputRef}
          type="search"
          placeholder={`Search (${mod}F)`}
          value={search}
          spellCheck={false}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') recordSearch()
            if (e.key !== 'Escape' || searchPanelOpen) return
            e.preventDefault()
            ;(e.target as HTMLInputElement).blur()
            setSearch('')
          }}
        />
        <button
          className={`search-pin${pinned ? ' pinned' : ''}`}
          disabled={!query}
          title={pinned ? 'Unpin this search' : 'Pin this search (saved in the database)'}
          aria-pressed={pinned}
          onClick={() => togglePinnedSearch(query)}
        >
          <Glyph name="pin" size={14} />
        </button>
      </div>
      {searchPanelOpen && (
        <div className="search-panel">
          <div className="search-panel-group">
            <div className="search-panel-title">Fields</div>
            {FIELDS.map(([k, label]) => (
              <Check key={k} label={label} checked={o.fields[k]} onChange={(on) => setSearchOptions({ ...o, fields: { ...o.fields, [k]: on } })} />
            ))}
          </div>
          <div className="search-panel-group">
            <div className="search-panel-title">Options</div>
            {OPTIONS.map(([k, label]) => (
              <Check key={k} label={label} checked={o[k]} onChange={(on) => setSearchOptions({ ...o, [k]: on })} />
            ))}
          </div>
          <div className="search-panel-footer">
            <span className="hint">
              Search one field with a prefix: <code>title:</code> <code>user:</code> <code>url:</code> <code>notes:</code> <code>tag:</code>
              {o.protectedFields && (
                <>
                  {' '}
                  <code>pass:</code>
                </>
              )}{' '}
              or a custom field name, like <code>"API key":abc</code>.
            </span>
            <button className="link-button" disabled={!customized} onClick={() => setSearchOptions(Q.defaultSearchOptions)}>
              Reset
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
