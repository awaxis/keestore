import { t } from '@shared/i18n'
import { useEffect, useMemo, useRef, useState, type DOMAttributes, type DragEvent, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import * as T from '../kdbx/totp'
import { imageIn, readQrImage } from '../qrImage'
import { copyTotp, copyTotpCode, updateDraft, useStore } from '../store'
import { Dialog } from './Modals'
import { Glyph } from './Icons'
import { TotpCountdown } from './TotpCountdown'
import type { TotpView } from '@shared/engine'
import { useVault } from '../vaultLink'

const mod = window.keestore.platform === 'darwin' ? '⌘' : 'Ctrl+'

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
/** A code as shown: two halves, or as dots while hidden. Steam codes are letters, in one piece. */
export function codeText(code: string, steam: boolean, hidden: boolean): string {
  const shown = hidden ? '•'.repeat(code.length) : code
  const half = Math.ceil(code.length / 2)
  return steam ? shown : `${shown.slice(0, half)} ${shown.slice(half)}`
}

function CodeView({ code, left, period, steam, onCopy, children }: { code: string; left: number; period: number; steam: boolean; onCopy: () => void; children?: ReactNode }): ReactNode {
  // Settings → Hide one-time codes (CR-060): shown on a click, for its period; the next code is hidden again.
  const hide = useStore((s) => s.settings.hideTotp)
  const [shown, setShown] = useState<string | null>(null)
  const visible = !hide || shown === code
  const act = visible ? onCopy : () => setShown(code)
  return (
    <div className="field-value totp">
      <span
        className={`field-text monospace totp-code copyable${visible ? '' : ' hidden-code'}`}
        data-secret
        role="button"
        tabIndex={0}
        title={visible ? t('totp.copy') : t('totp.show')}
        onClick={act}
        onKeyDown={(e) => e.key === 'Enter' && act()}
      >
        {codeText(code, steam, !visible)}
      </span>
      <TotpCountdown left={left} period={period} />
      <span className="field-actions">
        {hide && (
          <button className="icon-button" title={visible ? t('totp.hide') : t('totp.show')} aria-label={visible ? t('totp.hide') : t('totp.show')} onClick={() => setShown(visible ? null : code)}>
            <Glyph name={visible ? 'eye-off' : 'eye'} size={14} />
          </button>
        )}
        <button className="icon-button" title={t('totp.copy')} aria-label={t('totp.copy')} onClick={onCopy}>
          <Glyph name="copy" size={14} />
        </button>
        {children}
      </span>
    </div>
  )
}

/** The code of a one-time password being edited, computed here from the edit. */
function DraftCode({ totp, onCopy, children }: { totp: T.Totp; onCopy: () => void; children?: ReactNode }): ReactNode {
  const { code, left } = useTotpCode(totp)
  return (
    <CodeView code={code} left={left} period={totp.period} steam={totp.steam} onCopy={onCopy}>
      {children}
    </CodeView>
  )
}

/** A second counter, for the countdown. */
function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The current code of an entry's one-time password: the vault computes it, the secret stays there. */
export function TotpField({ doc, entry, labelExtra }: { doc: string; entry: string; labelExtra?: ReactNode }): ReactNode {
  const now = useNow()
  const [period, setPeriod] = useState(30)
  const step = Math.floor(now / 1000 / period)
  const view = useVault<TotpView>({ action: 'totp', doc, entry }, step)
  useEffect(() => {
    if (view && view.period !== period) setPeriod(view.period)
  }, [view, period])
  if (!view) return null
  return (
    <div className="field">
      <div className="field-label">
        {t('totp.code')}
        {labelExtra}
      </div>
      <CodeView code={view.code} left={view.period - (Math.floor(now / 1000) % view.period)} period={view.period} steam={view.steam} onCopy={() => void copyTotp(entry)} />
    </div>
  )
}

type TotpPatch = Pick<K.EntryDraft, 'custom' | 'totpText'>

/**
 * The one-time password of the entry being edited (CR-052): its code, computed from the edit, so the
 * site can be checked before Done; the secret and the settings in a popup.
 */
export function TotpEdit({ draft, labelExtra }: { draft: K.EntryDraft; labelExtra?: ReactNode }): ReactNode {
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
      <div className="field-label">
        {t('totp.code')}
        {/* The tick only once there is a one-time password to keep out. */}
        {totp && labelExtra}
      </div>
      {totp && !invalid ? (
        <DraftCode totp={totp} onCopy={() => void copyTotpCode(totp)}>
          {gear}
        </DraftCode>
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
  const qr = useQrPaste((found) =>
    setLocal((l) => ({ custom: T.writeTotp(l.custom, found, draft.title, draft.username), totpText: T.encodeBase32(found.secret) }))
  )
  return (
    <Dialog title={t('totp.title')} onClose={onClose} className="totp-dialog">
      <div className={`totp-drop${qr.dropping ? ' dropping' : ''}`} {...qr.dropHandlers}>
        <TotpForm
          draft={edited}
          onChange={(p) => {
            qr.clear()
            setLocal((l) => ({ ...l, ...p }))
          }}
          autoFocus={!had}
        />
        <div className="totp-qr">
          <button className="button" disabled={!qr.hasImage || qr.busy} title={t('totp.pasteQrHint', { paste: `${mod}V` })} onClick={qr.pasteFromButton}>
            <Glyph name="qrcode" size={14} /> {t('totp.pasteQr')}
          </button>
          {qr.message && (
            <span className={qr.message.ok ? 'totp-qr-done' : 'error'} role="status">
              {qr.message.text}
            </span>
          )}
        </div>
      </div>
      {totp && !invalid && (
        <div className="field">
          <div className="field-label">{t('totp.code')}</div>
          <DraftCode totp={totp} onCopy={() => void copyTotpCode(totp)} />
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

/** What a refused QR code is told (CR-056). */
const refusals: Record<T.QrRefusal, () => string> = {
  other: () => t('totp.qrRefused.other'),
  hotp: () => t('totp.qrRefused.hotp'),
  migration: () => t('totp.qrRefused.migration')
}

/** The settings a QR code brought, said in a few words: "6 digits, every 30 seconds". */
function describeTotp(totp: T.Totp): string {
  const parts = [t(totp.steam ? 'totp.nCharacters' : 'totp.nDigits', { n: totp.digits }), t('totp.every', { n: totp.period })]
  if (!totp.steam && totp.algorithm !== 'SHA-1') parts.push(totp.algorithm)
  return parts.join(', ')
}

/**
 * Reading a QR code from an image (CR-056): pasted with ⌘V / Ctrl+V while the dialog is open, dropped
 * on it, or taken from the clipboard with the Paste QR Code button. The image is only read here, in
 * memory; the window learns nothing else about the clipboard.
 */
function useQrPaste(onFound: (totp: T.Totp) => void): {
  hasImage: boolean
  busy: boolean
  dropping: boolean
  message: { ok: boolean; text: string } | null
  clear: () => void
  pasteFromButton: () => void
  dropHandlers: Pick<DOMAttributes<HTMLDivElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>
} {
  const [hasImage, setHasImage] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dropping, setDropping] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const found = useRef(onFound)
  found.current = onFound

  const read = useRef(async (image: Blob): Promise<void> => {
    setBusy(true)
    try {
      const text = await readQrImage(image)
      if (!text) return setMessage({ ok: false, text: t('totp.qrNone') })
      const result = T.totpFromQr(text)
      if ('refused' in result) return setMessage({ ok: false, text: refusals[result.refused]() })
      found.current(result.totp)
      setMessage({ ok: true, text: t('totp.qrRead', { settings: describeTotp(result.totp) }) })
    } catch {
      setMessage({ ok: false, text: t('totp.qrUnreadable') })
    } finally {
      setBusy(false)
    }
  }).current

  // Whether the button can be used: asked when the dialog opens, then every second, since a
  // screenshot can be copied while KeeStore stays in front.
  useEffect(() => {
    let current = true
    const check = (): void => void window.keestore.clipboardHasImage().then((has) => current && setHasImage(has))
    check()
    const timer = setInterval(check, 1000)
    return () => {
      current = false
      clearInterval(timer)
    }
  }, [])

  // ⌘V / Ctrl+V anywhere in the dialog. Text is left to the field it is pasted in.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent): void => {
      const image = imageIn(e.clipboardData)
      if (!image) return
      e.preventDefault()
      void read(image)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [read])

  const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer.types).includes('Files')
  return {
    hasImage,
    busy,
    dropping,
    message,
    clear: () => setMessage(null),
    pasteFromButton: () =>
      void window.keestore.clipboardImage().then((png) =>
        png ? read(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' })) : setMessage({ ok: false, text: t('totp.qrNone') })
      ),
    dropHandlers: {
      onDragOver: (e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      },
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      },
      onDrop: (e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.stopPropagation()
        setDropping(false)
        const image = imageIn(e.dataTransfer)
        if (image) void read(image)
        else setMessage({ ok: false, text: t('totp.qrNotImage') })
      }
    }
  }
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
      <div className="field-box one">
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
        <span className="field-box-buttons">
          <button className="icon-button" title={revealed ? t('hide') : t('show')} aria-label={revealed ? t('hide') : t('show')} onClick={() => setRevealed(!revealed)}>
            <Glyph name={revealed ? 'eye-off' : 'eye'} size={14} />
          </button>
        </span>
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
