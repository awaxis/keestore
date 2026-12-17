/**
 * An entry's browser access (CR-070): the sites it is allowed or denied for, on this computer and in the entry, with
 * Revoke, and KeePassXC's Browser Integration options. A discreet line in General leads here.
 */
import { t } from '@shared/i18n'
import type { BrowserOptions, BrowserSite, EntryDraft, EntryView } from '@shared/engine'
import type { ReactNode } from 'react'
import { revokeBrowserSite } from '../store'
import { Glyph } from './Icons'

const defaultOptions = (o: BrowserOptions): boolean => !o.hide && !o.skipAutoSubmit && o.httpAuth === 'any'

/** Under the URL in General: shown only when there is something to say. */
export function BrowserLine({ v, sites, onManage }: { v: EntryView; sites: BrowserSite[]; onManage: () => void }): ReactNode {
  const allowed = sites.filter((s) => s.allowed).length
  const denied = sites.length - allowed
  if (!sites.length && defaultOptions(v.browser)) return null
  const parts = [
    ...(v.browser.hide ? [t('browser.hidden')] : []),
    ...(allowed ? [t('browser.allowedOn', { n: allowed })] : []),
    ...(denied ? [t('browser.deniedOn', { n: denied })] : []),
    ...(!v.browser.hide && !sites.length ? [t('browser.options')] : [])
  ]
  return (
    <div className="browser-line">
      <Glyph name="globe" size={12} />
      <span>{parts.join(', ')}</span>
      <span aria-hidden>·</span>
      <button className="link-button" onClick={onManage}>
        {t('browser.manage')}
      </button>
    </div>
  )
}

/** `onDraft`: while editing, a site of the entry is taken out of the draft, saved with Done. */
function Sites({ entry, sites, onDraft }: { entry: string; sites: BrowserSite[]; onDraft?: (host: string) => void }): ReactNode {
  return (
    <div className="field">
      <div className="field-label">{t('browser.sites')}</div>
      <div className="list">
        {sites.length === 0 && <div className="empty-note">{t('browser.noSites')}</div>}
        {sites.map((s) => (
          <div key={`${s.where}:${s.host}`} className={`list-row browser-site ${s.allowed ? 'allowed' : 'denied'}`}>
            <Glyph name={s.allowed ? 'check' : 'close'} size={12} />
            <span className="browser-site-text">
              <span className="list-main selectable" title={s.host}>
                {s.host}
              </span>
              <span className="list-dim">
                <span className="browser-verdict">{s.allowed ? t('browser.allowed') : t('browser.denied')}</span> · {s.where === 'computer' ? t('browser.onComputer') : t('browser.inEntry')}
              </span>
            </span>
            <button className="button" onClick={() => (onDraft && s.where === 'entry' ? onDraft(s.host) : void revokeBrowserSite(entry, s))}>
              {t('browser.revoke')}
            </button>
          </div>
        ))}
      </div>
      <p className="hint">{t('browser.sitesText')}</p>
    </div>
  )
}

const httpAuthLabel = (h: BrowserOptions['httpAuth']): string => t(h === 'only' ? 'browser.httpOnly' : h === 'never' ? 'browser.httpNever' : 'browser.httpAny')

export function BrowserTab(props: { entry: string; v: EntryView; sites: BrowserSite[]; draft: EntryDraft | null; set: (p: Partial<EntryDraft>) => void }): ReactNode {
  const { draft, set } = props
  const o = draft?.browser ?? props.v.browser
  // While editing, the sites the entry keeps are those of the draft: one removed goes when the edit is saved.
  const sites = draft ? props.sites.filter((s) => s.where === 'computer' || (s.allowed ? o.allow : o.deny).includes(s.host)) : props.sites
  const change = (p: Partial<BrowserOptions>): void => set({ browser: { ...o, ...p } })
  return (
    <>
      <Sites entry={props.entry} sites={sites} onDraft={draft ? (host) => change({ allow: o.allow.filter((h) => h !== host), deny: o.deny.filter((h) => h !== host) }) : undefined} />
      <div className="field">
        <div className="field-label">{t('browser.optionsTitle')}</div>
        {draft ? (
          <>
            <label className="checkbox">
              <input type="checkbox" checked={o.hide} onChange={(e) => change({ hide: e.target.checked })} />
              {t('browser.hide')}
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={o.skipAutoSubmit} onChange={(e) => change({ skipAutoSubmit: e.target.checked })} />
              {t('browser.skipAutoSubmit')}
            </label>
            <label className="field browser-http">
              <div className="field-label">{t('browser.httpAuth')}</div>
              <select value={o.httpAuth} onChange={(e) => change({ httpAuth: e.target.value as BrowserOptions['httpAuth'] })}>
                {(['any', 'only', 'never'] as const).map((h) => (
                  <option key={h} value={h}>
                    {httpAuthLabel(h)}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <div className="browser-options">
            {(
              [
                [t('browser.hide'), o.hide ? t('browser.yes') : t('browser.no')],
                [t('browser.skipAutoSubmit'), o.skipAutoSubmit ? t('browser.yes') : t('browser.no')],
                [t('browser.httpAuth'), httpAuthLabel(o.httpAuth)]
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="browser-option">
                <span>{label}</span>
                <span className="list-dim">{value}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
