/**
 * Secure sharing (CR-072). Share…: what is shared, for how long and how many views, an optional share password, then
 * the link to send. The share is made by the vault engine and uploaded by the main process: the window only gets the
 * link, shows it and copies it. Open Shared Link…: what the link is (without using a view), then the share opens in a
 * read-only tab.
 */
import { formatDate, t } from '@shared/i18n'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type JSX, type ReactNode } from 'react'
import type { ExportCount } from '@shared/engine'
import { SHARE_EXPIRIES, SHARE_EXPIRIES_PLAN, SHARE_UNLIMITED, SHARE_VIEWS, parseShareLink, type ShareInfo, type ShareListed, type ShareMade, type ShareProblem } from '@shared/share'
import { encode } from 'uqr'
import type { AccountLimits } from '@shared/account'
import { changedBy, copyValue, openSharedTab, updateSettings, useStore } from '../store'
import { refreshViews, useVault } from '../vaultLink'
import { Dialog, Generator } from './Modals'

const close = (): void => useStore.setState({ modal: null })

const when = (iso: string): string => formatDate(new Date(iso))

const EXPIRY_LABELS: Record<number, () => string> = {
  3600: () => t('share.expires.hour'),
  86400: () => t('share.expires.day'),
  604800: () => t('share.expires.week'),
  2592000: () => t('share.expires.month'),
  7776000: () => t('share.expires.quarter')
}

const viewsLabel = (n: number | null): string =>
  n === null || n === SHARE_UNLIMITED ? t('share.views.unlimited') : n === 1 ? t('share.views.once') : t('share.views.n', { n })

/** The choices this computer's plan allows (signed in to an account), or the free ones. The service checks them. */
function choicesFor(limits: AccountLimits | undefined): { expiries: number[]; views: number[] } {
  if (!limits) return { expiries: [...SHARE_EXPIRIES], views: [...SHARE_VIEWS] }
  const expiries = [...SHARE_EXPIRIES, ...SHARE_EXPIRIES_PLAN].filter((s) => s <= limits.maxExpires)
  const views = SHARE_VIEWS.filter((n) => limits.maxViews === null || n <= limits.maxViews)
  return { expiries: expiries.length ? expiries : [SHARE_EXPIRIES[0]], views: limits.maxViews === null ? [...views, SHARE_UNLIMITED] : [...views] }
}

export function problemText(problem: ShareProblem, detail?: string): string {
  switch (problem) {
    case 'gone':
      return t('share.problem.gone')
    case 'unknown':
      return detail === 'link' ? t('share.problem.link') : t('share.problem.unknown')
    case 'too-big':
      return t('share.problem.tooBig')
    case 'signed-out':
      return t('share.signInNeeded')
    default:
      return t('share.problem.failed', { detail: detail ?? '' })
  }
}

export function ShareDialog({ doc, kind, ids }: { doc: string; kind: 'entry' | 'group'; ids: string[] }): ReactNode {
  const noticeSeen = useStore((s) => s.settings.shareNoticeSeen)
  const count = useVault<ExportCount>({
    action: 'exportCount',
    doc,
    options: { format: 'xml2', scope: kind === 'group' ? { kind: 'group', group: ids[0] } : { kind: 'entries', entries: ids }, recycleBin: false, csv: null }
  })
  const [refresh, setRefresh] = useState(0)
  const shares = useVault<ShareListed[]>(ids.length === 1 ? { action: 'shares', doc, kind, id: ids[0] } : null, refresh)
  // CR-076: the active links asked again once the dialog shows them, so their views left are current.
  const refreshed = useRef(false)
  useEffect(() => {
    if (refreshed.current || !shares?.length) return
    refreshed.current = true
    void window.keestore.shareRefresh(doc, shares.map((s) => s.id)).then((r) => {
      if (!r.changed) return
      setRefresh((n) => n + 1)
      void refreshViews()
    })
  }, [shares, doc])
  const [attachments, setAttachments] = useState(false)
  const [expires, setExpires] = useState<number>(86_400)
  const [views, setViews] = useState<number>(5)
  /** The plan's limits kept on this computer: no request when the dialog opens. */
  const [limits, setLimits] = useState<AccountLimits | undefined>(undefined)
  /** Sharing needs an account; null: not known yet. */
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  useEffect(
    () =>
      void window.keestore.accountState().then((s) => {
        setSignedIn(s.signedIn)
        setLimits(s.signedIn ? s.limits : undefined)
      }),
    []
  )
  const choices = choicesFor(limits)
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<ShareMade | null>(null)
  /** The listed link whose QR code is shown, in its own dialog: the list stays as tall as it is. */
  const [qrShown, setQrShown] = useState<string | null>(null)
  const formId = useId()

  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !count?.entries || !signedIn) return
    setBusy(true)
    setError(null)
    const r = await window.keestore.shareCreate({ doc, kind, ids, attachments, expires, views, password })
    setBusy(false)
    if (!r.ok) {
      if (r.problem === 'signed-out') setSignedIn(false)
      return setError(r.problem === 'signed-out' ? null : problemText(r.problem, r.cause))
    }
    // Recorded in the database, to revoke it later: a change to save.
    changedBy(doc)
    setRefresh((n) => n + 1)
    setMade(r.value)
    if (!noticeSeen) void updateSettings({ shareNoticeSeen: true })
  }

  const revoke = async (id: string): Promise<void> => {
    setError(null)
    const r = await window.keestore.shareRevoke(doc, id)
    if (!r.ok) return setError(problemText(r.problem, r.cause))
    changedBy(doc)
    setRefresh((n) => n + 1)
  }

  if (made) {
    return (
      <Dialog title={t('share.madeTitle')} icon="share" className="share-dialog" onClose={close}>
        <div className="form">
          <p>{t('share.made', { entries: t('count.entries', { n: made.entries }), date: when(made.expires), views: viewsLabel(made.views) })}</p>
          <div className="input-row share-link">
            <input readOnly value={made.link} aria-label={t('share.link')} onFocus={(e) => e.currentTarget.select()} spellCheck={false} />
            <button type="button" className="button primary" onClick={() => void copyValue(made.link, true, t('share.copied'))}>
              {t('copy')}
            </button>
          </div>
          <ShareQr link={made.link} />
          {password && <p className="hint share-password-hint">{t('share.sendPassword')}</p>}
          <p className="hint">{t('share.anyone')}</p>
        </div>
        <div className="modal-buttons">
          <span className="spacer" />
          <button type="button" className="button primary" onClick={close}>
            {t('done')}
          </button>
        </div>
      </Dialog>
    )
  }

  return (
    <Dialog title={t('share.title')} icon="share" className="share-dialog" onClose={close}>
      <form id={formId} className="form" onSubmit={(e) => void create(e)}>
        {!noticeSeen && <p className="share-notice">{t('share.notice')}</p>}
        {signedIn === false && (
          <div className="share-sign-in">
            <p>{t('share.signInNeeded')}</p>
            <button type="button" className="button" onClick={() => useStore.setState({ modal: { type: 'preferences', tab: 'account' } })}>
              {t('share.signIn')}
            </button>
          </div>
        )}
        {count && (
          <p>
            {kind === 'group'
              ? t('share.whatGroup', { entries: t('count.entries', { n: count.entries }) })
              : t('share.whatEntries', { entries: t('count.entries', { n: count.entries }) })}
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={attachments} onChange={(e) => setAttachments(e.target.checked)} />
          {t('share.attachments')}
        </label>
        <div className="share-limits">
          <label className="field">
            <div className="field-label">{t('share.expiresLabel')}</div>
            <select value={expires} onChange={(e) => setExpires(Number(e.target.value))}>
              {choices.expiries.map((s) => (
                <option key={s} value={s}>
                  {EXPIRY_LABELS[s]()}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <div className="field-label">{t('share.viewsLabel')}</div>
            <select value={views} onChange={(e) => setViews(Number(e.target.value))}>
              {choices.views.map((n) => (
                <option key={n} value={n}>
                  {viewsLabel(n)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <div className="field-label">{t('share.passwordLabel')}</div>
          <div className="input-row">
            <input type={shown ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder={t('share.passwordNone')} />
            <button type="button" className="button" onClick={() => setShown(!shown)}>
              {shown ? t('hide') : t('show')}
            </button>
            <button type="button" className="button" onClick={() => setGenerating(true)}>
              {t('export.generate')}
            </button>
          </div>
        </label>
        {!!shares?.length && (
          <div className="share-list">
            <div className="field-label">{t('share.active')}</div>
            {shares.map((s) => (
              <div key={s.id} className="share-row">
                <span className="share-row-text">{t('share.activeRow', { created: when(s.created), expires: when(s.expires), views: typeof s.viewsLeft === 'number' ? t('share.viewsLeft', { n: s.viewsLeft }) : viewsLabel(s.views) })}</span>
                <div className="input-row share-link">
                  {s.link && <input readOnly value={s.link} aria-label={t('share.link')} onFocus={(e) => e.currentTarget.select()} spellCheck={false} />}
                  {s.link && (
                    <button type="button" className="button" onClick={() => void copyValue(s.link as string, true, t('share.copied'))}>
                      {t('copy')}
                    </button>
                  )}
                  {s.link && (
                    <button type="button" className="button" onClick={() => setQrShown(s.link as string)}>
                      {t('share.showQr')}
                    </button>
                  )}
                  <button type="button" className="button" onClick={() => void revoke(s.id)}>
                    {t('share.revoke')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={busy || !count?.entries || !signedIn}>
          {busy ? t('share.creating') : t('share.create')}
        </button>
      </div>
      {qrShown && (
        <Dialog title={t('share.showQr')} icon="qrcode" className="share-qr-dialog" onClose={() => setQrShown(null)}>
          <ShareQr link={qrShown} />
          <div className="modal-buttons">
            <span className="spacer" />
            <button type="button" className="button primary" autoFocus onClick={() => setQrShown(null)}>
              {t('done')}
            </button>
          </div>
        </Dialog>
      )}
      {generating && (
        <Generator
          title={t('share.generateTitle')}
          onUse={(pw) => {
            setPassword(pw)
            setShown(true)
            setGenerating(false)
          }}
          onClose={() => setGenerating(false)}
        />
      )}
    </Dialog>
  )
}

export function OpenShareDialog({ link: given }: { link: string | null }): ReactNode {
  const [link, setLink] = useState(given ?? '')
  const [info, setInfo] = useState<ShareInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const formId = useId()
  const valid = !!parseShareLink(link)

  const look = async (text: string): Promise<void> => {
    setInfo(null)
    setError(null)
    if (!parseShareLink(text)) return
    setBusy(true)
    const r = await window.keestore.shareInfo(text.trim())
    setBusy(false)
    if (!r.ok) return setError(problemText(r.problem, r.cause))
    setInfo(r.value)
  }

  // A link pasted on the welcome screen: what it is, at once.
  useEffect(() => {
    if (given) void look(given)
  }, [given])

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !valid) return
    if (!info) return void look(link)
    setBusy(true)
    setError(null)
    const r = await window.keestore.shareOpen(link.trim())
    setBusy(false)
    if (!r.ok) return setError(problemText(r.problem, r.cause))
    close()
    await openSharedTab(r.value, info.passwordNeeded)
  }

  return (
    <Dialog title={t('share.openTitle')} icon="link" className="share-dialog" onClose={close}>
      <form id={formId} className="form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <div className="field-label">{t('share.link')}</div>
          <input
            autoFocus
            value={link}
            spellCheck={false}
            placeholder={t('share.linkPlaceholder')}
            onChange={(e) => {
              setLink(e.target.value)
              setInfo(null)
              setError(null)
            }}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text')
              if (parseShareLink(text)) {
                e.preventDefault()
                setLink(text.trim())
                void look(text)
              }
            }}
          />
        </label>
        {link && !valid && <div className="hint">{t('share.problem.link')}</div>}
        {info && (
          <div className="share-info">
            <p>{t('share.info', { date: when(info.expires), views: info.viewsLeft === null ? t('share.views.unlimited') : t('share.viewsLeft', { n: info.viewsLeft }) })}</p>
            {info.passwordNeeded && <p className="hint">{t('share.needsPassword')}</p>}
            <p className="hint">{t('share.useView')}</p>
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={busy || !valid}>
          {info ? t('share.open') : t('share.check')}
        </button>
      </div>
    </Dialog>
  )
}

/** The link as a QR code, drawn as one SVG path (dark modules on a white quiet zone, readable in dark mode too). */
function ShareQr({ link }: { link: string }): JSX.Element {
  const path = useMemo(() => {
    const { data } = encode(link, { ecc: 'M', border: 0 })
    let d = ''
    data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)))
    return { d, size: data.length }
  }, [link])
  const q = 4
  const box = path.size + q * 2
  return (
    <svg className="share-qr" viewBox={`0 0 ${box} ${box}`} role="img" aria-label={t('share.qr')} shapeRendering="crispEdges">
      <rect width={box} height={box} fill="#fff" />
      <path d={path.d} transform={`translate(${q} ${q})`} fill="#000" />
    </svg>
  )
}
