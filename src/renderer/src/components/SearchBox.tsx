import { t } from '@shared/i18n'
import { T } from '../i18n'
import { Fragment, useEffect, useRef, type ReactNode } from 'react'
import * as Q from '../kdbx/search'
import { focusSearchEvent, recordSearch, setSearch, setSearchOptions, togglePinnedSearch, useStore } from '../store'
import { Glyph } from './Icons'
import { useVault } from '../vaultLink'
import type { SidebarView } from '@shared/engine'

export { focusSearchEvent } from '../store'

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

const FIELDS: [keyof Q.SearchFields, 'title' | 'username' | 'search.website' | 'notes' | 'search.custom' | 'tags'][] = [
  ['title', 'title'],
  ['username', 'username'],
  ['url', 'search.website'],
  ['notes', 'notes'],
  ['custom', 'search.custom'],
  ['tags', 'tags']
]

const OPTIONS: [Exclude<keyof Q.SearchOptions, 'fields'>, 'search.case' | 'search.regex' | 'search.protected' | 'history' | 'search.group'][] = [
  ['caseSensitive', 'search.case'],
  ['regex', 'search.regex'],
  ['protectedFields', 'search.protected'],
  ['history', 'history'],
  ['groupOnly', 'search.group']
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
  const { docId, db, search, searchOptions: o, searchPanelOpen } = useStore()
  const pins = useVault<SidebarView>(docId && db ? { action: 'sidebar', doc: docId, counts: false } : null)?.pinned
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
  const pinned = !!query && !!pins?.some((p) => p.query === query)
  const error = search ? Q.queryError(search, o) : null
  const customized = !Q.sameOptions(o, Q.defaultSearchOptions)
  const togglePanel = (): void => useStore.setState({ searchPanelOpen: !searchPanelOpen })

  return (
    <div
      ref={boxRef}
      className={`list-search${inToolbar ? ' in-toolbar' : ''}`}
      onBlur={(e) => {
        // Above the list, shown by Search or Find (CR-071): it goes once left empty, its options closed.
        if (inToolbar || boxRef.current?.contains(e.relatedTarget as Node)) return
        const s = useStore.getState()
        if (s.listSearch && !s.search && !s.searchPanelOpen) useStore.setState({ listSearch: false })
      }}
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
          title={t('search.options')}
          aria-expanded={searchPanelOpen}
          onClick={togglePanel}
        >
          <Glyph name="search" size={14} />
          <Glyph name="chevron" size={8} />
        </button>
        <input
          ref={inputRef}
          type="search"
          placeholder={t('search.placeholder', { key: `${mod}F` })}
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
          title={pinned ? t('search.unpin') : t('search.pin')}
          aria-pressed={pinned}
          onClick={() => void togglePinnedSearch(query)}
        >
          <Glyph name="pin" size={14} />
        </button>
      </div>
      {searchPanelOpen && (
        <div className="search-panel">
          <div className="search-panel-group">
            <div className="search-panel-title">{t('search.fields')}</div>
            {FIELDS.map(([k, label]) => (
              <Check key={k} label={t(label)} checked={o.fields[k]} onChange={(on) => setSearchOptions({ ...o, fields: { ...o.fields, [k]: on } })} />
            ))}
          </div>
          <div className="search-panel-group">
            <div className="search-panel-title">{t('search.optionsTitle')}</div>
            {OPTIONS.map(([k, label]) => (
              <Check key={k} label={t(label)} checked={o[k]} onChange={(on) => setSearchOptions({ ...o, [k]: on })} />
            ))}
          </div>
          <div className="search-panel-footer">
            <span className="hint">
              <T
                k="search.help"
                v={{
                  // The query language is the same in every interface language.
                  fields: (
                    <>
                      <code>title:</code> <code>user:</code> <code>url:</code> <code>notes:</code> <code>tag:</code>
                      {o.protectedFields && (
                        <>
                          {' '}
                          <code>pass:</code>
                        </>
                      )}
                    </>
                  ),
                  example: <code>"API key":abc</code>
                }}
              />
              <br />
              <T k="search.exact" v={{ example: <code>title:=Gmail</code>, empty: <code>user:=""</code> }} />
              <br />
              <T
                k="search.conditions"
                v={{
                  list: (
                    <>
                      {Q.CONDITIONS.map((c, i) => (
                        <Fragment key={c}>
                          {i > 0 && ' '}
                          <code>{c}</code>
                        </Fragment>
                      ))}
                    </>
                  )
                }}
              />
            </span>
            <button className="link-button" disabled={!customized} onClick={() => setSearchOptions(Q.defaultSearchOptions)}>
              {t('search.reset')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
