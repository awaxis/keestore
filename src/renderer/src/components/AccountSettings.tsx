/**
 * Settings → Account (CR-072 addition: accounts and device keys). Signed out: the address, this computer's name,
 * Send Code (after the check of CR-074: Checking…, then a tick), then the code and Sign In. Signed in: the address, the plan and its limits, the account's devices
 * (rename, remove), its browser sessions on share.keestore.app (remove, CR-079), its name (read only, changed on the
 * website's Profile page, CR-081), and Sign Out. The device key itself never reaches the window. Signed out because the service
 * said it doesn't know the device (BUG-022, its key kept): Try Again, or Sign In Again.
 * CR-083: Shared with me: the shares sent to the account's address, opened from here (without the key when it was
 * encrypted to this computer's key, otherwise with it).
 */
import { formatDate, t } from '@shared/i18n'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AccountDevice, AccountInfo, AccountLimits, AccountProblem, AccountState } from '@shared/account'
import { neverExpires, parseShareKey, type SharedWithMe } from '@shared/share'
import { openSharedTab, useStore } from '../store'
import { problemText as shareProblemText } from './ShareDialogs'
import { formatSize } from './Inspector'
import { SignOutCopies } from './HostedDialogs'
import { Glyph } from './Icons'
import { LegalNote } from './LegalNote'

function problemText(problem: AccountProblem, cause?: string): string {
  switch (problem) {
    case 'bad-email':
      return t('account.badEmail')
    case 'bad-code':
      return t('account.badCode')
    case 'too-many-devices':
      return t('account.tooManyDevices')
    case 'too-many':
      return t('account.tooMany')
    case 'signed-out':
      return t('account.signedOut')
    case 'clock':
      return t('account.clock')
    case 'off':
      return t('account.off')
    case 'weak-store':
      return t('account.weakStore')
    case 'puzzle':
      return t('account.puzzle')
    default:
      return t('account.failed', { error: cause ?? '' })
  }
}

/** A plan's size limit: whole sizes without decimals (256 KB, 25 MB). */
function limitSize(bytes: number): string {
  const mb = bytes / (1024 * 1024)
  const kb = bytes / 1024
  if (Number.isInteger(mb) && mb >= 1) return t('size.mega', { n: mb })
  if (Number.isInteger(kb) && kb >= 1) return t('size.kilo', { n: kb })
  return formatSize(bytes)
}

export function limitsText(l: AccountLimits): string {
  return t('account.limits', {
    size: limitSize(l.maxBytes),
    days: t('account.days', { n: Math.round(l.maxExpires / 86_400) }),
    views: l.maxViews === null ? t('account.viewsAny') : t('account.viewsMax', { n: l.maxViews })
  })
}

/** Removed: said so. Unknown to the service (BUG-022): the page says it itself, with Try Again. */
const signedOutWhy = (cause?: string): string | null => (cause === 'unknown-device' ? null : t('account.signedOut'))

const planName = (plan: string): string => (plan === 'pro' ? t('account.planPro') : plan === 'free' ? t('account.planFree') : plan)

export function AccountSettings(): ReactNode {
  const [state, setState] = useState<AccountState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** BUG-022: the device the service didn't know is set aside for a new sign-in. */
  const [again, setAgain] = useState(false)
  const refresh = (): Promise<void> => window.keestore.accountState().then(setState)
  useEffect(() => void refresh(), [])
  if (!state) return null
  return (
    <div className="form account-page">
      {notice && <p className="hint warning">{notice}</p>}
      {state.signedIn ? (
        <SignedIn
          state={state}
          onSignedOut={(why) => {
            setNotice(why)
            void refresh()
          }}
        />
      ) : state.refused && !again ? (
        <Refused
          state={state}
          onSignedIn={(s) => {
            setNotice(null)
            setState(s)
          }}
          onSignInAgain={() => {
            setNotice(null)
            setAgain(true)
          }}
        />
      ) : (
        <SignIn
          state={state}
          initialEmail={state.refused?.email}
          onSignedIn={(s) => {
            setNotice(null)
            setAgain(false)
            setState(s)
          }}
        />
      )}
    </div>
  )
}

/** BUG-022: the service said it doesn't know this computer's device; its key is kept for Try Again. */
function Refused({ state, onSignedIn, onSignInAgain }: { state: AccountState; onSignedIn: (s: AccountState) => void; onSignInAgain: () => void }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const kept = state.refused!

  async function retry(): Promise<void> {
    setBusy(true)
    setError(null)
    const r = await window.keestore.accountRetry()
    setBusy(false)
    if (r.ok && r.value.signedIn) return onSignedIn(r.value)
    if (r.ok) return setError(t('account.stillRefused'))
    setError(r.problem === 'signed-out' && r.cause === 'unknown-device' ? t('account.stillRefused') : problemText(r.problem, r.cause))
  }

  return (
    <>
      <div className="field">
        <div className="field-label">{t('account.email')}</div>
        <div className="account-email">{kept.email}</div>
      </div>
      <p className="hint warning account-refused">{t('account.refused', { name: kept.deviceName })}</p>
      <div className="input-row">
        <button className="button primary" disabled={busy} onClick={() => void retry()}>
          {t('account.tryAgain')}
        </button>
        <button className="button" disabled={busy} onClick={onSignInAgain}>
          {t('account.signInAgain')}
        </button>
      </div>
      <p className="hint">{t('account.signInAgainText')}</p>
      {error && <div className="error">{error}</div>}
    </>
  )
}

function SignIn({ state, initialEmail, onSignedIn }: { state: AccountState; initialEmail?: string; onSignedIn: (s: AccountState) => void }): ReactNode {
  const [email, setEmail] = useState(initialEmail ?? '')
  const [name, setName] = useState(state.computerName)
  const [code, setCode] = useState('')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [weakOk, setWeakOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The check before a code (CR-074): solving, then done while the code is asked. */
  const [check, setCheck] = useState<'checking' | 'checked' | null>(null)

  async function sendCode(e?: FormEvent): Promise<void> {
    e?.preventDefault()
    const address = sentTo ?? email.trim()
    setBusy(true)
    setError(null)
    setCheck('checking')
    const proof = await window.keestore.accountCheck(address)
    if (!proof.ok) {
      setBusy(false)
      setCheck(null)
      if (proof.problem !== 'cancelled') setError(problemText(proof.problem, proof.cause))
      return
    }
    setCheck('checked')
    const r = await window.keestore.accountRequestCode(address, name.trim(), proof.value)
    setBusy(false)
    setCheck(null)
    if (!r.ok) return setError(problemText(r.problem, r.cause))
    setSentTo(address)
    setCode('')
  }

  async function signIn(e: FormEvent): Promise<void> {
    e.preventDefault()
    if (!sentTo) return
    setBusy(true)
    setError(null)
    const r = await window.keestore.accountSignIn(sentTo, code.trim(), name.trim(), weakOk)
    setBusy(false)
    if (!r.ok) return setError(problemText(r.problem, r.cause))
    onSignedIn(r.value)
  }

  const weak = !state.secureStore
  return (
    <>
      <p className="hint">{t('account.intro')}</p>
      {!sentTo ? (
        <form className="form" onSubmit={(e) => void sendCode(e)}>
          <label className="field">
            <div className="field-label">{t('account.email')}</div>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" spellCheck={false} maxLength={254} autoFocus />
          </label>
          <label className="field">
            <div className="field-label">{t('account.deviceName')}</div>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} spellCheck={false} />
          </label>
          <div className="input-row">
            <button className="button primary" type="submit" disabled={busy || !email.trim()}>
              {t('account.sendCode')}
            </button>
          </div>
        </form>
      ) : (
        <form className="form" onSubmit={(e) => void signIn(e)}>
          <p className="hint">{t('account.codeSent', { email: sentTo })}</p>
          <label className="field">
            <div className="field-label">{t('account.code')}</div>
            <input
              className="account-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              autoFocus
            />
          </label>
          {weak && (
            <>
              <p className="hint warning">{t('account.weakStore')}</p>
              <label className="checkbox">
                <input type="checkbox" checked={weakOk} onChange={(e) => setWeakOk(e.target.checked)} />
                {t('account.weakStoreOk')}
              </label>
            </>
          )}
          <div className="input-row">
            <button className="button primary" type="submit" disabled={busy || code.length !== 6 || (weak && !weakOk)}>
              {t('account.signIn')}
            </button>
            <button className="button" type="button" disabled={busy} onClick={() => void sendCode()}>
              {t('account.sendAgain')}
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={() => {
                setSentTo(null)
                setError(null)
              }}
            >
              {t('account.otherEmail')}
            </button>
          </div>
        </form>
      )}
      <div className="account-check" role="status" aria-live="polite">
        {check === 'checking' && (
          <>
            <svg className="account-check-turn" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span>{t('account.checking')}</span>
            <button className="button" type="button" onClick={() => void window.keestore.accountCancelCheck()}>
              {t('cancel')}
            </button>
          </>
        )}
        {check === 'checked' && (
          <>
            <span className="account-check-done">
              <Glyph name="check" size={14} />
            </span>
            <span>{t('account.checked')}</span>
          </>
        )}
      </div>
      {error && <div className="error">{error}</div>}
      <LegalNote />
    </>
  )
}

function SignedIn({ state, onSignedOut }: { state: AccountState; onSignedOut: (why: string | null) => void }): ReactNode {
  const [info, setInfo] = useState<AccountInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Databases with changes the account doesn't have: asked about before signing out. */
  const [unsent, setUnsent] = useState<string[] | null>(null)

  async function load(): Promise<void> {
    const r = await window.keestore.accountInfo()
    if (r.ok) {
      setInfo(r.value)
      setError(null)
    } else if (r.problem === 'signed-out') onSignedOut(signedOutWhy(r.cause))
    else setError(problemText(r.problem, r.cause))
  }
  useEffect(() => void load(), [])

  async function act(run: () => Promise<{ ok: true } | { ok: false; problem: AccountProblem; cause?: string }>): Promise<boolean> {
    setBusy(true)
    const r = await run()
    setBusy(false)
    if (r.ok) return true
    if (r.problem === 'signed-out') onSignedOut(signedOutWhy(r.cause))
    else setError(problemText(r.problem, r.cause))
    return false
  }

  async function signOut(): Promise<void> {
    setBusy(true)
    // Changes the account doesn't have yet would be lost with their copies (CR-100): tried again, then asked about.
    const names = unsent ?? (await window.keestore.hostedSend())
    if (names.length && !unsent) {
      setBusy(false)
      return setUnsent(names)
    }
    await window.keestore.accountSignOut()
    setBusy(false)
    onSignedOut(null)
  }

  return (
    <>
      <div className="field">
        <div className="field-label">{t('account.email')}</div>
        <div className="account-email">{info?.email ?? state.email}</div>
      </div>
      {info ? (
        <>
          <div className="field">
            <div className="field-label">{t('account.name')}</div>
            <div className="input-row account-name">
              {info.name ? <span>{info.name}</span> : <span className="hint">{t('account.nameNone')}</span>}
              <a href={info.profileUrl} target="_blank" rel="noreferrer">
                {t('account.nameEdit')}
              </a>
            </div>
          </div>
          <div className="field">
            <div className="field-label">{t('account.plan')}</div>
            <div>
              <strong>{planName(info.plan)}</strong> — <span className="hint">{limitsText(info.limits)}</span>
            </div>
            <p className="hint">{t('account.manage')}</p>
          </div>
          <div className="field">
            <div className="field-label">{t('account.devices')}</div>
            <ul className="account-devices">
              {info.devices.map((d) => (
                <DeviceRow
                  key={d.id}
                  device={d}
                  busy={busy}
                  onRename={(name) => void act(() => window.keestore.accountRename(d.id, name)).then((ok) => { if (ok) void load() })}
                  onRemove={() =>
                    act(() => window.keestore.accountRemove(d.id)).then((ok) => {
                      if (!ok) return
                      if (d.current) onSignedOut(null)
                      else void load()
                    })
                  }
                />
              ))}
            </ul>
          </div>
          <div className="field">
            <div className="field-label">{t('account.sessions')}</div>
            {info.sessions.length ? (
              <ul className="account-devices account-sessions">
                {info.sessions.map((s) => (
                  <li key={s.id} className="account-device">
                    <div className="input-row">
                      <div className="account-device-name">
                        <strong>{s.name}</strong>
                        <div className="hint">
                          {t('account.added', { date: formatDate(new Date(s.created)) })} · {t('account.lastUsed', { date: formatDate(new Date(s.lastUsed)) })}
                        </div>
                      </div>
                      <span className="spacer" />
                      <button className="button" disabled={busy} onClick={() => void act(() => window.keestore.accountEndSession(s.id)).then((ok) => { if (ok) void load() })}>
                        {t('account.remove')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">{t('account.sessionsNone')}</p>
            )}
          </div>
          <SharedWithMeList others={info.devices.length > 1 || info.sessions.length > 0} onSignedOut={() => onSignedOut(null)} />
        </>
      ) : (
        !error && <p className="hint">{t('account.loading')}</p>
      )}
      {error && <div className="error">{error}</div>}
      <div className="field">
        <div className="input-row">
          <button className={`button${unsent ? ' danger' : ''}`} disabled={busy} onClick={() => void signOut()}>
            {unsent ? t('hosted.signOutAnyway') : t('account.signOut')}
          </button>
        </div>
        <p className="hint">{t('account.signOutText')}</p>
        <SignOutCopies unsent={unsent} />
      </div>
    </>
  )
}

function DeviceRow(props: { device: AccountDevice; busy: boolean; onRename: (name: string) => void; onRemove: () => void }): ReactNode {
  const { device: d, busy } = props
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(d.name)
  const [confirming, setConfirming] = useState(false)
  const lastUsed = d.lastUsed ? t('account.lastUsed', { date: formatDate(new Date(d.lastUsed)) }) : t('account.neverUsed')
  // When it was added tells apart devices of the same name (one computer signed in again).
  const added = d.created && !Number.isNaN(Date.parse(d.created)) ? t('account.added', { date: formatDate(new Date(d.created)) }) : ''
  const used = added ? `${added} · ${lastUsed}` : lastUsed
  return (
    <li className="account-device">
      {editing ? (
        <form
          className="input-row"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) props.onRename(name.trim())
            setEditing(false)
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoFocus aria-label={t('account.deviceName')} />
          <button className="button primary" type="submit" disabled={!name.trim()}>
            {t('apply')}
          </button>
          <button className="button" type="button" onClick={() => setEditing(false)}>
            {t('cancel')}
          </button>
        </form>
      ) : confirming ? (
        <div className="account-device-confirm">
          <p className="hint warning">{t('account.removeConfirm', { name: d.name })}</p>
          <div className="input-row">
            <button className="button danger" disabled={busy} onClick={props.onRemove}>
              {t('account.remove')}
            </button>
            <button className="button" onClick={() => setConfirming(false)}>
              {t('cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="input-row">
          <div className="account-device-name">
            <strong>{d.name}</strong>
            {d.current && <span className="account-this"> — {t('account.thisDevice')}</span>}
            <div className="hint">{used}</div>
          </div>
          <span className="spacer" />
          <button className="button" disabled={busy} onClick={() => setEditing(true)}>
            {t('account.rename')}
          </button>
          <button className="button" disabled={busy} onClick={() => setConfirming(true)}>
            {t('account.remove')}
          </button>
        </div>
      )}
    </li>
  )
}

/** CR-083: why a share sent to the account is gone, in words. */
function goneText(s: SharedWithMe): string {
  if (s.goneReason === 'revoked') return t('account.sharedRevoked')
  if (s.goneReason === 'burned') return t('account.sharedBurned')
  if (s.goneReason === 'expired') return t('account.sharedExpired')
  return t('account.sharedGone')
}

/** CR-083: the shares sent to the account's address, each opened from here. */
function SharedWithMeList({ others, onSignedOut }: { others: boolean; onSignedOut: () => void }): ReactNode {
  const [list, setList] = useState<SharedWithMe[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  /** The share asking its key (not readable here), and the key typed. */
  const [asking, setAsking] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [readable, setReadable] = useState<string | null>(null)

  async function load(): Promise<void> {
    const r = await window.keestore.accountSharedWithMe()
    if (r.ok) setList(r.value)
    else if (r.problem === 'signed-out') onSignedOut()
    else setError(t('account.sharedFailed'))
  }
  useEffect(() => void load(), [])

  async function open(s: SharedWithMe, typed: string | null): Promise<void> {
    setBusy(s.id)
    setError(null)
    const r = await window.keestore.shareOpenShared(s.id, typed)
    setBusy(null)
    if (!r.ok) {
      if (r.problem === 'no-copy') return void (setAsking(s.id), setKey(''))
      if (r.problem === 'signed-out') return onSignedOut()
      setError(shareProblemText(r.problem, r.cause))
      if (r.problem === 'gone') void load()
      return
    }
    setAsking(null)
    useStore.setState({ modal: null })
    await openSharedTab(r.value, s.passwordNeeded)
  }

  async function makeReadable(): Promise<void> {
    setBusy('readable')
    const r = await window.keestore.accountMakeReadable()
    setBusy(null)
    setReadable(r.ok ? t('account.sharedReadableDone', { n: r.value }) : t('account.sharedFailed'))
  }

  const live = list?.filter((s) => !s.goneAt) ?? []
  return (
    <div className="field shared-with-me">
      <div className="field-label">{t('account.sharedWithMe')}</div>
      {list === null && !error && <p className="hint">{t('account.loading')}</p>}
      {list && !list.length && <p className="hint">{t('account.sharedNone')}</p>}
      {!!list?.length && (
        <ul className="account-devices shared-list">
          {list.map((s) => {
            const views = s.viewsLeft === null ? t('share.views.unlimited') : t('share.viewsLeft', { n: s.viewsLeft })
            const keyBytes = asking === s.id && key ? parseShareKey(key) : null
            return (
              <li key={s.id} className={`account-device shared-item${s.goneAt ? ' gone' : ''}`}>
                <div className="input-row">
                  <div className="account-device-name">
                    <strong>{s.subject || t('account.sharedNoSubject')}</strong>
                    <div className="hint">
                      {s.sender ? (s.sender.name ? `${s.sender.name} <${s.sender.email}>` : s.sender.email) : t('account.sharedNoSender')} · {t('account.sharedSent', { date: formatDate(new Date(s.created)) })}
                    </div>
                    <div className="hint">
                      {s.goneAt ? goneText(s) : neverExpires(s.expires) ? views : `${t('account.sharedExpires', { date: formatDate(new Date(s.expires)) })} · ${views}`}
                      {!s.goneAt && (s.readableHere ? ` · ${t('account.sharedReadable')}` : ` · ${t('account.sharedNeedsKey')}`)}
                    </div>
                  </div>
                  <span className="spacer" />
                  {!s.goneAt && asking !== s.id && (
                    <button className="button" disabled={!!busy} onClick={() => void open(s, null)}>
                      {t('share.open')}
                    </button>
                  )}
                </div>
                {asking === s.id && (
                  <form
                    className="input-row shared-key"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (keyBytes) void open(s, key)
                    }}
                  >
                    <input className="share-key" autoFocus value={key} spellCheck={false} autoComplete="off" placeholder={t('share.keyPlaceholder')} aria-label={t('share.key')} aria-invalid={!!key && !keyBytes} onChange={(e) => setKey(e.target.value)} />
                    <button type="submit" className="button primary" disabled={!keyBytes || !!busy}>
                      {t('share.open')}
                    </button>
                    <button type="button" className="button" onClick={() => setAsking(null)}>
                      {t('cancel')}
                    </button>
                  </form>
                )}
                {asking === s.id && <p className="hint">{key && !keyBytes ? t('share.keyWrongShape') : t('account.sharedAskKey')}</p>}
              </li>
            )
          })}
        </ul>
      )}
      {others && live.some((s) => s.readableHere) && (
        <div className="input-row">
          <button className="button" disabled={!!busy} onClick={() => void makeReadable()}>
            {t('account.sharedMakeReadable')}
          </button>
          {readable && <span className="hint">{readable}</span>}
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  )
}
