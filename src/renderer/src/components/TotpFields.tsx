import { t } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import * as T from '../kdbx/totp'
import { copyTotp, copyTotpCode, updateDraft } from '../store'
import { Dialog } from './Modals'
import { Glyph } from './Icons'

/** The current code of a one-time password and its seconds left, kept up to date. */
function useTotpCode(totp: T.Totp): { code: string; left: number } {
  const [now, setNow] = useState(Date.now)
  const [code, setCode] = useState('')
  const step = Math.floor(now / 1000 / totp.period)
  const key = `${T.encodeBase32(totp.secret)} ${totp.period} ${totp.digits} ${totp.algorithm} ${totp.steam}`

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    let current = true
    void T.totpCode(totp, step * totp.period * 1000).then((c) => current && setCode(c))
    return () => {
      current = false
    }
    // `totp` is rebuilt at every render; `key` says when it really changes.
  }, [key, step])

  return { code, left: T.totpRemaining(totp, now) }
}

/** The code with its countdown and a copy button; a click on the code copies it too. */
function CodeView({ totp, onCopy, children }: { totp: T.Totp; onCopy: () => void; children?: ReactNode }): ReactNode {
  const { code, left } = useTotpCode(totp)
  const half = Math.ceil(code.length / 2)
  return (
    <div className="field-value totp">
      <span className="field-text monospace totp-code copyable" data-secret role="button" tabIndex={0} title={t('totp.copy')} onClick={onCopy} onKeyDown={(e) => e.key === 'Enter' && onCopy()}>
        {totp.steam ? code : `${code.slice(0, half)} ${code.slice(half)}`}
      </span>
      <span className={`totp-left${left <= 5 ? ' ending' : ''}`} title={t('totp.left', { n: left })}>
        {left} s
      </span>
      <span className="field-actions">
        <button className="icon-button" title={t('totp.copy')} aria-label={t('totp.copy')} onClick={onCopy}>
          <Glyph name="copy" size={14} />
        </button>
        {children}
      </span>
    </div>
  )
}

/** The current code with its countdown. */
export function TotpField({ entry, totp }: { entry: K.Entry; totp: T.Totp }): ReactNode {
  return (
    <div className="field">
      <div className="field-label">{t('totp.code')}</div>
      <CodeView totp={totp} onCopy={() => void copyTotp(entry.uuid.id)} />
    </div>
  )
}

type TotpPatch = Pick<K.EntryDraft, 'custom' | 'totpText'>

/**
 * The one-time password of the entry being edited (CR-052): its code, computed from the edit, so the
 * site can be checked before Done; the secret and the settings in a popup.
 */
export function TotpEdit({ draft }: { draft: K.EntryDraft }): ReactNode {
  const [open, setOpen] = useState(false)
  const totp = useMemo(() => T.readTotp(draft.custom), [draft.custom])
  const invalid = K.invalidTotp(draft)
  const gear = (
    <button className="icon-button" title={t('totp.settings')} aria-label={t('totp.settings')} onClick={() => setOpen(true)}>
      <Glyph name="options" size={14} />
    </button>
  )
  return (
    <div className="field">
      <div className="field-label">{t('totp.code')}</div>
      {totp && !invalid ? (
        <CodeView totp={totp} onCopy={() => void copyTotpCode(totp)}>
          {gear}
        </CodeView>
      ) : invalid ? (
        <div className="field-value totp">
          <span className="error">{t('totp.invalid')}</span>
          <span className="field-actions">{gear}</span>
        </div>
      ) : (
        <button className="button add-row" onClick={() => setOpen(true)}>
          <Glyph name="plus" size={12} /> {t('totp.setUp')}
        </button>
      )}
      {open && <TotpSettings draft={draft} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** The secret and the settings, changed apart from the edit until OK (CR-052). */
function TotpSettings({ draft, onClose }: { draft: K.EntryDraft; onClose: () => void }): ReactNode {
  const [local, setLocal] = useState<TotpPatch>({ custom: draft.custom, totpText: draft.totpText })
  const edited = { ...draft, ...local }
  const totp = T.readTotp(edited.custom)
  const invalid = K.invalidTotp(edited)
  const had = !!T.readTotp(draft.custom)
  return (
    <Dialog title={t('totp.title')} onClose={onClose} className="totp-dialog">
      <TotpForm draft={edited} onChange={(p) => setLocal((l) => ({ ...l, ...p }))} autoFocus={!had} />
      {totp && !invalid && (
        <div className="field">
          <div className="field-label">{t('totp.code')}</div>
          <CodeView totp={totp} onCopy={() => void copyTotpCode(totp)} />
        </div>
      )}
      <div className="modal-buttons">
        {had && (
          <button
            className="button danger"
            onClick={() => {
              updateDraft<K.EntryDraft>({ custom: T.writeTotp(draft.custom, null, draft.title, draft.username), totpText: '' })
              onClose()
            }}
          >
            {t('totp.remove')}
          </button>
        )}
        <span className="spacer" />
        <button className="button" onClick={onClose}>
          {t('cancel')}
        </button>
        <button
          className="button primary"
          disabled={invalid}
          onClick={() => {
            updateDraft<K.EntryDraft>(local)
            onClose()
          }}
        >
          {t('ok')}
        </button>
      </div>
    </Dialog>
  )
}

/** The secret and the settings of a one-time password. */
function TotpForm({ draft, onChange, autoFocus }: { draft: K.EntryDraft; onChange: (p: Partial<TotpPatch>) => void; autoFocus?: boolean }): ReactNode {
  const [revealed, setRevealed] = useState(false)
  const totp = useMemo(() => T.readTotp(draft.custom), [draft.custom])
  const text = draft.totpText ?? (totp ? T.encodeBase32(totp.secret) : '')
  const invalid = K.invalidTotp(draft)

  // The last one that could be read: clearing the secret and typing another keeps its fields and settings.
  const last = useRef(draft.custom)
  if (totp) last.current = draft.custom
  const base = (): K.CustomField[] => {
    if (totp) return draft.custom
    const used = T.usedTotpFields(last.current)
    return [...draft.custom.filter((f) => !used.has(f.key)), ...last.current.filter((f) => used.has(f.key))]
  }
  const settings = totp ?? T.readTotp(last.current)

  const write = (t: T.Totp | null, totpText: string): void =>
    onChange({ custom: T.writeTotp(t ? base() : draft.custom, t, draft.title, draft.username), totpText })
  const onText = (value: string): void => {
    if (!value.trim()) return totp ? write(null, '') : onChange({ totpText: '' })
    const parsed = T.parseTotp(value)
    // Kept as typed until it can be read; the fields only change then.
    if (!parsed) return onChange({ totpText: value })
    const bare = !/^\s*otpauth:|(^|&)key=/i.test(value)
    // A bare secret keeps the settings; a URI brings its own and is replaced by its secret.
    write(bare && settings ? { ...settings, secret: parsed.secret } : parsed, bare ? value : T.encodeBase32(parsed.secret))
  }
  const change = (p: Partial<T.Totp>): void => {
    if (totp) write({ ...totp, ...p }, text)
  }
  const [period, setPeriod] = useState<string | null>(null)
  const digits = [6, 7, 8]
  if (totp && !digits.includes(totp.digits)) digits.push(totp.digits)

  return (
    <div className="field">
      <div className="field-label">{t('totp.secret')}</div>
      <div className="input-row">
        <input
          data-secret
          type={revealed ? 'text' : 'password'}
          className="monospace"
          aria-label={t('totp.secret')}
          value={text}
          onChange={(e) => onText(e.target.value)}
          autoFocus={autoFocus}
          placeholder={t('totp.placeholder')}
          spellCheck={false}
          autoComplete="off"
        />
        <button className="icon-button" title={revealed ? t('hide') : t('show')} aria-label={revealed ? t('hide') : t('show')} onClick={() => setRevealed(!revealed)}>
          <Glyph name={revealed ? 'eye-off' : 'eye'} size={14} />
        </button>
      </div>
      {invalid && <div className="error">{t('totp.invalid')}</div>}
      {totp && !invalid && (
        <div className="totp-settings">
          <select
            aria-label={t('totp.type')}
            value={totp.steam ? 'steam' : totp.algorithm}
            onChange={(e) => {
              const v = e.target.value
              if (v === 'steam') change({ steam: true, algorithm: 'SHA-1', digits: T.STEAM_DIGITS })
              else change({ steam: false, algorithm: v as T.TotpAlgorithm, digits: totp.steam ? 6 : totp.digits })
            }}
          >
            <option value="SHA-1">SHA-1</option>
            <option value="SHA-256">SHA-256</option>
            <option value="SHA-512">SHA-512</option>
            <option value="steam">Steam</option>
          </select>
          <select aria-label={t('totp.digits')} value={totp.digits} disabled={totp.steam} onChange={(e) => change({ digits: Number(e.target.value) })}>
            {digits.map((n) => (
              <option key={n} value={n}>
                {t(totp.steam ? 'totp.nCharacters' : 'totp.nDigits', { n })}
              </option>
            ))}
          </select>
          <label className="totp-period" title={t('totp.validity')}>
            <input
              type="number"
              aria-label={t('totp.period')}
              min={1}
              max={86400}
              value={period ?? totp.period}
              onChange={(e) => {
                setPeriod(e.target.value)
                const n = Number(e.target.value)
                if (Number.isInteger(n) && n >= 1 && n <= 86400) change({ period: n })
              }}
              onBlur={() => setPeriod(null)}
            />
            s
          </label>
        </div>
      )}
    </div>
  )
}
