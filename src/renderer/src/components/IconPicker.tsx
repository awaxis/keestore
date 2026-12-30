import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { CustomIconView } from '@shared/engine'
import type { IconSet } from '@shared/iconSets'
import { hostProblem, parseUrl } from '../kdbx/urls'
import { addCustomIcon, deleteCustomIcon, errorMessage, useStore } from '../store'
import { useVault, vaultRequest } from '../vaultLink'
import { iconPickerState, keepIconPickerState, SUGGESTED_SET, type IconPickerState, type IconSection } from './iconPickerState'
import { customIconUrl, Glyph, KP_ICON_COUNT, KpIcon, toIconPng } from './Icons'
import { Dialog } from './Modals'
import { standardIconNames } from './standardIconNames'

const close = (): void => useStore.setState({ modal: null })

/** For the search: no accents, no capitals. */
const plain = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()

/** The host Load from URL asks: null when there is no web address. */
function iconHost(url: string): string | null {
  const parsed = parseUrl(url)
  return parsed && /^https?:$/.test(parsed.url.protocol) && !hostProblem(parsed.url.hostname) ? parsed.url.host : null
}

export function IconPicker(props: { current: number; currentCustom: string | null; url?: string; onPick: (n: number, customIcon: string | null) => void }): ReactNode {
  const docId = useStore((s) => s.docId)
  const list = useVault<CustomIconView[]>(docId ? { action: 'icons', doc: docId } : null)
  // Always offered; one is copied into the database when the entry or group is saved with it (CR-091).
  const suggested = useVault<CustomIconView[]>({ action: 'suggestedIcons' }) ?? []
  const [sets, setSets] = useState<IconSet[]>([])
  const [state, setState] = useState(iconPickerState)
  const [query, setQuery] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    void window.keestore.iconSets().then((s) => open.current && setSets(s), () => undefined)
    return () => {
      open.current = false
      window.keestore.cancelSiteIcon()
    }
  }, [])
  // A click chooses; OK (or a double-click) applies the choice (CR-049).
  const [chosen, setChosen] = useState<{ n: number; custom: string | null }>({ n: props.current, custom: props.currentCustom })
  const usage = useVault<number>(docId && confirming ? { action: 'iconUsage', doc: docId, id: confirming } : null) ?? 0
  if (!docId) return null
  const inDatabase = new Set(list?.map((i) => i.id))
  const host = iconHost(props.url ?? '')
  const apply = async (n: number, customIcon: string | null): Promise<void> => {
    let custom = customIcon
    if (custom && !inDatabase.has(custom)) {
      // The engine is given only the icon chosen; saving the edit copies it into the database.
      const icon = sets.flatMap((s) => s.icons).find((i) => i.id === custom)
      if (icon) await vaultRequest({ action: 'offerIcon', icon: { id: icon.id, name: icon.name, data: icon.data } })
      // Chosen, then its set was removed in Settings.
      const known = await vaultRequest({ action: 'offeredIcon', id: custom })
      if (!known.ok || !known.value) custom = null
    }
    if (!open.current) return
    props.onPick(n, custom)
    close()
  }
  const change = (next: Partial<IconPickerState>): void => {
    const all = { ...state, ...next }
    setState(all)
    keepIconPickerState(all)
  }
  const manage = (): void =>
    useStore.setState({
      modal: { type: 'preferences', tab: 'icon-sets', back: { type: 'icon-picker', current: chosen.n, currentCustom: chosen.custom, url: props.url, onPick: props.onPick } }
    })

  const addImage = async (): Promise<void> => {
    setError(null)
    try {
      const file = await window.keestore.openImageDialog()
      if (!file) return
      const png = await toIconPng(file.data)
      const id = await addCustomIcon(png, file.name.replace(/\.[^.]+$/, ''))
      if (id) setChosen({ n: props.current, custom: id })
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const loadFromUrl = async (): Promise<void> => {
    if (!host) return
    setError(null)
    setLoading(true)
    try {
      const data = await window.keestore.loadSiteIcon(props.url ?? '')
      if (!open.current) return
      if (!data) return setError(t('icons.none', { host }))
      const png = await toIconPng(data)
      if (!open.current) return
      const id = await addCustomIcon(png, host, true)
      if (id && open.current) setChosen({ n: props.current, custom: id })
    } catch (err) {
      if (open.current) setError(errorMessage(err))
    } finally {
      if (open.current) setLoading(false)
    }
  }

  const customCell = (icon: CustomIconView, own: boolean): ReactNode => (
    <button
      key={icon.id}
      className={`icon-cell${icon.id === chosen.custom ? ' on' : ''}${own && icon.id === confirming ? ' marked' : ''}`}
      aria-pressed={icon.id === chosen.custom}
      aria-label={icon.name || t('icons.unnamed')}
      title={own ? t('icons.tip', { name: icon.name || t('icons.unnamed') }) : icon.name}
      onClick={() => setChosen({ n: chosen.n, custom: icon.id })}
      onDoubleClick={() => void apply(chosen.n, icon.id)}
      onContextMenu={(e) => {
        e.preventDefault()
        if (!own) return
        void window.keestore
          .showContextMenu([{ id: 'delete', label: t('icons.delete') }])
          .then((choice) => choice === 'delete' && setConfirming(icon.id))
      }}
    >
      <img src={customIconUrl(icon.data)} width={20} height={20} alt="" draggable={false} className="custom-icon" />
    </button>
  )
  const standardCell = ({ n, name }: { n: number; name: string }): ReactNode => (
    <button
      key={n}
      className={`icon-cell${n === chosen.n && !chosen.custom ? ' on' : ''}`}
      aria-pressed={n === chosen.n && !chosen.custom}
      aria-label={name}
      title={name}
      onClick={() => setChosen({ n, custom: null })}
      onDoubleClick={() => void apply(n, null)}
    >
      <KpIcon n={n} size={20} />
    </button>
  )

  const searching = plain(query) !== ''
  const matches = ({ name }: { name: string }): boolean => plain(name).includes(plain(query))
  const standard = standardIconNames().map((name, n) => ({ n, name })).filter(matches)
  const offered = [{ id: SUGGESTED_SET, name: t('icons.suggested'), icons: suggested }, ...sets]
  // The one last shown may have been removed since.
  const current = offered.find((s) => s.id === state.set) ?? offered[0]
  const own = (list ?? []).filter(matches)
  const found = offered.map((s) => ({ ...s, icons: s.icons.filter(matches) })).filter((s) => s.icons.length > 0)

  const section = (id: IconSection, title: string, count: number, content: ReactNode): ReactNode => {
    const folded = state.folded.includes(id)
    return (
      <section className={`icon-part ${id}`}>
        <h3 className="icon-section">
          <button aria-expanded={!folded} onClick={() => change({ folded: folded ? state.folded.filter((f) => f !== id) : [...state.folded, id] })}>
            <span className={`disclosure${folded ? '' : ' open'}`}>
              <Glyph name="chevron" size={12} />
            </span>
            {title} <span className="tab-count">{count}</span>
          </button>
        </h3>
        {!folded && content}
      </section>
    )
  }
  /** While searching, what was found shows without folding, in every set. */
  const results = (key: string, title: string, icons: ReactNode[]): ReactNode =>
    icons.length > 0 && (
      <section key={key} className="icon-part">
        <h3 className="icon-section">
          {title} <span className="tab-count">{icons.length}</span>
        </h3>
        <div className="icon-grid">{icons}</div>
      </section>
    )

  return (
    <Dialog title={t('icons.title')} className="icon-picker">
      <input type="search" className="icon-search" value={query} placeholder={t('icons.search')} aria-label={t('icons.search')} onChange={(e) => setQuery(e.target.value)} />
      {searching ? (
        <>
          {results('standard', t('icons.standard'), standard.map(standardCell))}
          {found.map((s) => results(s.id, s.name, s.icons.map((i) => customCell(i, false))))}
          {results('database', t('icons.custom'), own.map((i) => customCell(i, true)))}
          {!standard.length && !found.length && !own.length && <p className="hint">{t('icons.notFound')}</p>}
        </>
      ) : (
        <>
          {/* Three parts (CR-093): the standard icons, the sets one at a time, and the icons the database holds. */}
          {section('standard', t('icons.standard'), KP_ICON_COUNT, <div className="icon-grid">{standard.map(standardCell)}</div>)}
          {section(
            'sets',
            t('icons.sets'),
            offered.length,
            <>
              <div className="input-row icon-set-row">
                <select value={current.id} aria-label={t('icons.sets')} onChange={(e) => change({ set: e.target.value })}>
                  {offered.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.icons.length})
                    </option>
                  ))}
                </select>
                <span className="spacer" />
                <button className="button" onClick={manage}>
                  {t('sets.manage')}
                </button>
              </div>
              <div className="icon-grid">{current.icons.map((i) => customCell(i, false))}</div>
            </>
          )}
          {section('database', t('icons.custom'), own.length, own.length === 0 ? <p className="hint">{t('icons.empty')}</p> : <div className="icon-grid">{own.map((i) => customCell(i, true))}</div>)}
        </>
      )}
      {confirming && (
        <div className="confirm-bar">
          <span>
            {t('icons.confirm')} {usage > 0 ? t('icons.used', { n: usage }) : t('icons.unused')}
          </span>
          <button className="button" onClick={() => setConfirming(null)}>
            {t('cancel')}
          </button>
          <button
            className="button danger"
            onClick={() => {
              void deleteCustomIcon(confirming)
              if (chosen.custom === confirming) setChosen({ n: chosen.n, custom: null })
              setConfirming(null)
            }}
          >
            {t('delete')}
          </button>
        </div>
      )}

      {error && <div className="error">{error}</div>}
      <div className="modal-buttons">
        <button className="button" disabled={loading} onClick={() => void addImage()}>
          {t('icons.add')}
        </button>
        {props.url !== undefined && (
          <button className="button" disabled={!host || loading} title={host ? t('icons.loadTip', { host }) : t('icons.badUrl')} onClick={() => void loadFromUrl()}>
            {loading ? t('icons.loading') : t('icons.load')}
          </button>
        )}
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={() => void apply(chosen.n, chosen.custom)}>
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}
