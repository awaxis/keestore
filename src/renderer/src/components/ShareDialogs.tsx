/**
 * Secure sharing (CR-072). Share…: what is shared, for how long and how many views, an optional share password, then
 * the link to send. The share is made by the vault engine and uploaded by the main process: the window only gets the
 * link, shows it and copies it. Open Shared Link…: what the link is (without using a view), then the share opens in a
 * read-only tab.
 */
import { formatDate, t } from '@shared/i18n'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type JSX, type ReactNode } from 'react'
import type { EntryView, ExportCount, GroupView } from '@shared/engine'
import {
  SHARE_EXCLUDE_TOTP,
  SHARE_EXPIRIES,
  SHARE_EXPIRIES_PLAN,
  SHARE_NEVER,
  SHARE_REOPEN_CHOICES,
  SHARE_REOPEN_ONCE_MAX,
  SHARE_SUBJECT_MAX,
  SHARE_UNLIMITED,
  SHARE_VIEWS,
  neverExpires,
  parseShareLink,
  type ShareExclude,
  type ShareInfo,
  type ShareListed,
  type ShareMade,
  type ShareProblem
} from '@shared/share'
import { encode } from 'uqr'
import type { AccountLimits } from '@shared/account'
import { changedBy, copyValue, openSharedTab, updateSettings, useStore } from '../store'
import { entryRequest, groupRequest, refreshViews, useVault } from '../vaultLink'
import { isPasskeyField } from '../kdbx/passkey'
import { isTotpField } from '../kdbx/totp'
import { isUrlField } from '../kdbx/urls'
import { Glyph } from './Icons'
import { InheritedChip, fieldLabel } from './ShareExclude'
import { Dialog, Generator } from './Modals'

const close = (): void => useStore.setState({ modal: null })

const when = (iso: string): string => formatDate(new Date(iso))

/** CR-077: the Expires after choice of a specific date (Never is SHARE_NEVER). */
const ON_DATE = -1

/** A date and time as a datetime-local input takes it. */
function localInput(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** The date offered first: in 7 days at 23:59, or the latest the plan allows. */
function firstDate(maxSeconds: number, now = new Date()): string {
  const d = new Date(now.getTime() + 7 * 86_400_000)
  d.setHours(23, 59, 0, 0)
  const max = new Date(now.getTime() + maxSeconds * 1000)
  return localInput(d > max ? max : d)
}

const EXPIRY_LABELS: Record<number, () => string> = {
  3600: () => t('share.expires.hour'),
  86400: () => t('share.expires.day'),
  604800: () => t('share.expires.week'),
  2592000: () => t('share.expires.month'),
  7776000: () => t('share.expires.quarter')
}

/** CR-078: a re-open delay as the Share dialog names it. */
const reopenLabel = (m: number): string => (m === 60 ? t('share.reopen.hour') : m === 1440 ? t('share.reopen.day') : t('share.reopen.minutes', { n: m }))

const viewsLabel = (n: number | null): string =>
  n === null || n === SHARE_UNLIMITED ? t('share.views.unlimited') : n === 1 ? t('share.views.once') : t('share.views.n', { n })

/** The choices this computer's plan allows (signed in to an account), or the free ones. The service checks them. */
function choicesFor(limits: AccountLimits | undefined): { expiries: number[]; views: number[]; never: boolean } {
  if (!limits) return { expiries: [...SHARE_EXPIRIES], views: [...SHARE_VIEWS], never: false }
  const expiries = [...SHARE_EXPIRIES, ...SHARE_EXPIRIES_PLAN].filter((s) => s <= limits.maxExpires)
  const views = SHARE_VIEWS.filter((n) => limits.maxViews === null || n <= limits.maxViews)
  // CR-077: Never comes with views without limit.
  const never = limits.allowNever === true && limits.maxViews === null
  return { expiries: expiries.length ? expiries : [SHARE_EXPIRIES[0]], views: limits.maxViews === null ? [...views, SHARE_UNLIMITED] : [...views], never }
}

/** The fields and attachments of an entry that a share can leave out: those with a value. */
function excludable(v: EntryView): ShareExclude {
  const fields: string[] = []
  if (v.username.filled) fields.push('UserName')
  if (v.password.filled) fields.push('Password')
  if (v.hasTotp) fields.push(SHARE_EXCLUDE_TOTP)
  if (v.url.filled || v.custom.some((f) => isUrlField(f.key))) fields.push('URL')
  if (v.notes.filled) fields.push('Notes')
  for (const f of v.custom) if (!isUrlField(f.key) && !isTotpField(f.key) && !isPasskeyField(f.key)) fields.push(f.key)
  return { fields, files: v.attachments.map((a) => a.name) }
}

/**
 * CR-077: what this share of one entry leaves out, starting from the entry's own exclusions: a chip each, with × to
 * include it again, and Exclude… to add one. Never saved to the entry.
 */
function ShareExcludeEdit({ v, value, attachments, onChange }: { v: EntryView; value: ShareExclude; attachments: boolean; onChange: (x: ShareExclude) => void }): ReactNode {
  const all = excludable(v)
  // CR-080: what the entry's groups keep out stays out: locked chips, not offered again.
  const inherited = new Set(v.shareInherited.map((i) => i.name))
  const chips = [...value.fields.filter((n) => !inherited.has(n)).map((name) => ({ kind: 'fields' as const, name })), ...(attachments ? value.files.map((name) => ({ kind: 'files' as const, name })) : [])]
  const left = [...all.fields.filter((n) => !value.fields.includes(n) && !inherited.has(n)).map((name) => ({ kind: 'fields' as const, name })), ...(attachments ? all.files.filter((n) => !value.files.includes(n)).map((name) => ({ kind: 'files' as const, name })) : [])]
  return (
    <div className="field share-exclude">
      <div className="field-label">{t('share.excludedLabel')}</div>
      <div className="share-exclude-chips">
        {!chips.length && !inherited.size && <span className="hint">{t('share.excludeNone')}</span>}
        {chips.map((c) => {
          const label = c.kind === 'files' ? c.name : fieldLabel(c.name)
          return (
            <span key={`${c.kind}:${c.name}`} className="tag tag-chip">
              <span className="tag-chip-text">
                {c.kind === 'files' && <Glyph name="paperclip" size={11} />} {label}
              </span>
              <button type="button" className="tag-chip-remove" title={t('share.excludeRemove', { name: label })} aria-label={t('share.excludeRemove', { name: label })} onClick={() => onChange({ ...value, [c.kind]: value[c.kind].filter((n) => n !== c.name) })}>
                <Glyph name="close" size={10} />
              </button>
            </span>
          )
        })}
        {v.shareInherited.map((i) => (
          <InheritedChip key={`inherited:${i.name}`} {...i} />
        ))}
        {left.length > 0 && (
          <select
            className="share-exclude-add"
            aria-label={t('share.excludeAdd')}
            value=""
            onChange={(e) => {
              const [kind, ...rest] = e.target.value.split(':')
              const name = rest.join(':')
              if (kind === 'fields' || kind === 'files') onChange({ ...value, [kind]: [...value[kind], name] })
            }}
          >
            <option value="" disabled>
              {t('share.excludeAdd')}
            </option>
            {left.map((c) => (
              <option key={`${c.kind}:${c.name}`} value={`${c.kind}:${c.name}`}>
                {c.kind === 'files' ? c.name : fieldLabel(c.name)}
              </option>
            ))}
          </select>
        )}
      </div>
      <p className="hint">{t('share.excludeHint')}</p>
    </div>
  )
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
  /** CR-078: the re-open delay in minutes (0: off), and whether it is typed (Custom…). */
  const [reopen, setReopen] = useState(0)
  const [reopenTyped, setReopenTyped] = useState<string | null>(null)
  /** CR-077: the date chosen with Specific date…, as the input gives it. */
  const [date, setDate] = useState('')
  // CR-077: one entry shared: what this link leaves out, from the entry's own exclusions.
  const single = kind === 'entry' && ids.length === 1
  const entry = useVault<EntryView>(single ? entryRequest(doc, ids[0]) : null)
  const [exclude, setExclude] = useState<ShareExclude | null>(null)
  if (entry && !exclude) setExclude(entry.shareExclude)
  // CR-079: the subject the service keeps for the account's history: the title, as the sender leaves it.
  const group = useVault<GroupView>(kind === 'group' ? groupRequest(doc, ids[0]) : null)
  const [subject, setSubject] = useState<string | null>(null)
  if (subject === null) {
    const title = single ? (entry ? entry.title.value || t('new.entry') : null) : kind === 'group' ? (group ? group.name : null) : t('share.entriesTitle', { n: ids.length })
    if (title !== null) setSubject([...title].slice(0, SHARE_SUBJECT_MAX).join(''))
  }
  /** The plan's limits kept on this computer: no request when the dialog opens. */
  const [limits, setLimits] = useState<AccountLimits | undefined>(undefined)
  /** Sharing needs an account; null: not known yet. */
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  useEffect(
    () =>
      void window.keestore.accountState().then(async (s) => {
        setSignedIn(s.signedIn)
        setLimits(s.signedIn ? s.limits : undefined)
        // Limits kept before CR-077 don't say whether Never is allowed: asked once.
        if (s.signedIn && s.limits && (s.limits.allowNever === undefined || s.limits.maxReopenMinutes === undefined)) {
          const info = await window.keestore.accountInfo()
          if (info.ok) setLimits(info.value.limits)
        }
      }),
    []
  )
  const choices = choicesFor(limits)
  // CR-078: a re-open delay counts for shares that count their views; one that opens once, 10 minutes at most.
  const maxReopen = limits?.maxReopenMinutes ?? 0
  const counted = expires !== SHARE_NEVER && views !== SHARE_UNLIMITED
  const once = views === 1
  const reopenChoices = once ? SHARE_REOPEN_CHOICES.filter((m) => m <= SHARE_REOPEN_ONCE_MAX) : SHARE_REOPEN_CHOICES.filter((m) => m <= maxReopen)
  const typedMinutes = reopenTyped === null ? null : Number(reopenTyped)
  const reopenWrong = reopenTyped !== null && !(Number.isSafeInteger(typedMinutes) && (typedMinutes as number) >= 1 && (typedMinutes as number) <= maxReopen)
  const reopenMinutes = !counted || maxReopen === 0 ? 0 : reopenTyped !== null ? (reopenWrong ? 0 : (typedMinutes as number)) : reopen
  const chooseViews = (n: number): void => {
    setViews(n)
    // Once: the delay is held to 10 minutes, without a typed one.
    if (n === 1 && (reopenTyped !== null || reopen > SHARE_REOPEN_ONCE_MAX)) {
      setReopenTyped(null)
      setReopen(Math.min(reopen || SHARE_REOPEN_ONCE_MAX, SHARE_REOPEN_ONCE_MAX))
    }
  }
  const maxSeconds = limits?.maxExpires ?? SHARE_EXPIRIES[SHARE_EXPIRIES.length - 1]
  const never = expires === SHARE_NEVER
  /** The seconds a specific date gives from now, or null when it's out of bounds. */
  const dateSeconds = (): number | null => {
    const at = new Date(date).getTime()
    const s = Math.floor((at - Date.now()) / 1000)
    return Number.isFinite(at) && s >= 60 && s <= maxSeconds ? s : null
  }
  const dateWrong = expires === ON_DATE && dateSeconds() === null
  const chooseExpiry = (value: number): void => {
    setExpires(value)
    if (value === SHARE_NEVER) setViews(SHARE_UNLIMITED)
    if (value === ON_DATE && !date) setDate(firstDate(maxSeconds))
  }
  const [password, setPassword] = useState('')
  /** A share password is asked only when the user wants one. */
  const [protect, setProtect] = useState(false)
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
    const seconds = expires === ON_DATE ? dateSeconds() : expires
    if (seconds === null) return
    setBusy(true)
    setError(null)
    const r = await window.keestore.shareCreate({ doc, kind, ids, attachments, expires: seconds, views: seconds === SHARE_NEVER ? SHARE_UNLIMITED : views, password, reopen: seconds === SHARE_NEVER ? 0 : reopenMinutes, ...(single && exclude ? { exclude } : {}), subject: (subject ?? '').trim() })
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
          <p>
            {neverExpires(made.expires)
              ? t('share.madeNever', { entries: t('count.entries', { n: made.entries }), views: viewsLabel(made.views) })
              : t('share.made', { entries: t('count.entries', { n: made.entries }), date: when(made.expires), views: viewsLabel(made.views) })}
          </p>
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
        <label className="field">
          <div className="field-label">{t('share.subject')}</div>
          <input className="share-subject" value={subject ?? ''} maxLength={SHARE_SUBJECT_MAX} onChange={(e) => setSubject(e.target.value)} />
          <div className="hint">{t('share.subjectHint')}</div>
        </label>
        <div className="share-limits">
          <label className="field">
            <div className="field-label">{t('share.expiresLabel')}</div>
            <select value={expires} onChange={(e) => chooseExpiry(Number(e.target.value))}>
              {choices.expiries.map((s) => (
                <option key={s} value={s}>
                  {EXPIRY_LABELS[s]()}
                </option>
              ))}
              {choices.never && <option value={SHARE_NEVER}>{t('share.expires.never')}</option>}
              <option value={ON_DATE}>{t('share.expires.date')}</option>
            </select>
          </label>
          <label className="field">
            <div className="field-label">{t('share.viewsLabel')}</div>
            <select value={never ? SHARE_UNLIMITED : views} disabled={never} onChange={(e) => chooseViews(Number(e.target.value))}>
              {choices.views.map((n) => (
                <option key={n} value={n}>
                  {viewsLabel(n)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {expires === ON_DATE && (
          <label className="field">
            <div className="field-label">{t('share.expiresOn')}</div>
            <input
              type="datetime-local"
              value={date}
              min={localInput(new Date(Date.now() + 60_000))}
              max={localInput(new Date(Date.now() + maxSeconds * 1000))}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={dateWrong}
            />
            {dateWrong && <div className="error">{t('share.dateProblem', { min: formatDate(new Date(Date.now() + 60_000)), max: formatDate(new Date(Date.now() + maxSeconds * 1000)) })}</div>}
          </label>
        )}
        {never && <p className="hint">{t('share.neverHint')}</p>}
        {counted && maxReopen > 0 && (
          <div className="share-limits">
            <label className="field">
              <div className="field-label">{t('share.reopenLabel')}</div>
              <select
                value={reopenTyped !== null ? 'typed' : String(reopen)}
                onChange={(e) => {
                  if (e.target.value === 'typed') return setReopenTyped(String(reopen || 15))
                  setReopenTyped(null)
                  setReopen(Number(e.target.value))
                }}
              >
                <option value="0">{t('share.reopen.off')}</option>
                {reopenChoices.map((m) => (
                  <option key={m} value={m}>
                    {reopenLabel(m)}
                  </option>
                ))}
                {!once && <option value="typed">{t('share.reopen.custom')}</option>}
              </select>
            </label>
            {reopenTyped !== null && (
              <label className="field">
                <div className="field-label">{t('share.reopenMinutes')}</div>
                <input type="number" min={1} max={maxReopen} step={1} value={reopenTyped} onChange={(e) => setReopenTyped(e.target.value)} aria-invalid={reopenWrong} />
                {reopenWrong && <div className="error">{t('share.reopenProblem', { max: maxReopen })}</div>}
              </label>
            )}
          </div>
        )}
        {counted && reopenMinutes > 0 && <p className={`hint${once ? ' share-reopen-warning' : ''}`}>{once ? t('share.reopenOnce') : t('share.reopenHint')}</p>}
        {single && entry && exclude && <ShareExcludeEdit v={entry} value={exclude} attachments={attachments} onChange={setExclude} />}
        {!single && <p className="hint">{t('share.excludeGroup')}</p>}
        <label className="check">
          <input
            type="checkbox"
            checked={protect}
            onChange={(e) => {
              setProtect(e.target.checked)
              // Off: no password goes with the link.
              if (!e.target.checked) setPassword('')
            }}
          />
          {t('share.protect')}
        </label>
        {protect && (
          <label className="field">
            <div className="field-label">{t('share.passwordLabel')}</div>
            <div className="input-row">
              <input autoFocus type={shown ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" spellCheck={false} aria-label={t('share.passwordLabel')} />
              <button type="button" className="button" onClick={() => setShown(!shown)}>
                {shown ? t('hide') : t('show')}
              </button>
              <button type="button" className="button" onClick={() => setGenerating(true)}>
                {t('export.generate')}
              </button>
            </div>
          </label>
        )}
        {!!shares?.length && (
          <div className="share-list">
            <div className="field-label">{t('share.active')}</div>
            {shares.map((s) => (
              <div key={s.id} className="share-row">
                <span className="share-row-text">
                  {(() => {
                    const views = typeof s.viewsLeft === 'number' ? t('share.viewsLeft', { n: s.viewsLeft }) : viewsLabel(s.views)
                    return neverExpires(s.expires) ? t('share.activeRowNever', { created: when(s.created), views }) : t('share.activeRow', { created: when(s.created), expires: when(s.expires), views })
                  })()}
                </span>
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
        <button type="submit" form={formId} className="button primary" disabled={busy || !count?.entries || !signedIn || dateWrong || (counted && reopenWrong)}>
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
  // CR-078: the unlocked database of this window: a share made from it opens without a view.
  const docId = useStore((s) => (s.db ? s.docId : null))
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
    const r = await window.keestore.shareInfo(text.trim(), docId)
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
    const r = await window.keestore.shareOpen(link.trim(), docId)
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
            <p>
              {(() => {
                const views = info.viewsLeft === null ? t('share.views.unlimited') : t('share.viewsLeft', { n: info.viewsLeft })
                return neverExpires(info.expires) ? t('share.infoNever', { views }) : t('share.info', { date: when(info.expires), views })
              })()}
            </p>
            {info.passwordNeeded && <p className="hint">{t('share.needsPassword')}</p>}
            <p className="hint">{info.owned ? t('share.ownOpen') : t('share.useView')}</p>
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
