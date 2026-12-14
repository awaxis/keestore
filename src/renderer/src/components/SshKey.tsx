import { t } from '@shared/i18n'
import type { SshKeyInfo } from '@shared/api'
import { useEffect, useState, type ReactNode } from 'react'
import * as K from '../kdbx/database'
import * as S from '../kdbx/ssh'
import { addSshKey, copyValue, errorMessage, removeSshKey, updateDraft, useStore } from '../store'
import { Glyph } from './Icons'
import { useVault } from '../vaultLink'
import type { SshKeyView } from '@shared/engine'

type KeyState = { info: SshKeyInfo | null; error: string | null }

/** What a key file being edited is, and whether the agent has it. The draft holds the key while editing. */
function useKey(file: ArrayBuffer | null, passphrase: string, seen: unknown): KeyState {
  return useKeyInfo(() => (file ? window.keestore.sshKeyInfo(file, passphrase) : null), [seen, passphrase])
}

/**
 * What the key of a saved entry is, and whether the agent has it. Asked of the main process, which gets the key
 * from the vault itself: this page never has it (CR-057 part 3).
 */
function useSavedKey(doc: string | null, entry: string, seen: unknown): KeyState {
  return useKeyInfo(() => (doc ? window.keestore.vaultSshInfo(doc, entry) : null), [doc, entry, seen])
}

function useKeyInfo(ask: () => Promise<SshKeyInfo | null> | null, deps: unknown[]): KeyState {
  const [state, setState] = useState<KeyState>({ info: null, error: null })
  const rev = useStore((s) => s.sshRev)
  useEffect(() => {
    let current = true
    const asked = ask()
    if (!asked) setState({ info: null, error: null })
    else {
      asked.then(
        (info) => current && setState({ info, error: null }),
        (err: unknown) => current && setState({ info: null, error: errorMessage(err) })
      )
    }
    return () => {
      current = false
    }
    // `deps` say when the key may have changed; `rev` when the agent did.
  }, [...deps, rev])
  return state
}

const typeName = (info: SshKeyInfo): string =>
  info.type === 'ssh-ed25519' ? 'Ed25519' : info.type === 'ssh-rsa' ? `RSA ${info.bits}` : `ECDSA ${info.bits}`

function Row({ label, children, copy }: { label: string; children: string; copy?: string }): ReactNode {
  return (
    <div className="field">
      <div className="field-label">{label}</div>
      <div className="field-value">
        <span className="field-text" title={children}>
          {children}
        </span>
        {copy && (
          <span className="field-actions">
            <button className="icon-button" title={t('field.copy', { label })} aria-label={t('field.copy', { label })} onClick={() => void copyValue(copy, false, t('field.copied', { label }))}>
              <Glyph name="copy" size={14} />
            </button>
          </span>
        )}
      </div>
    </div>
  )
}

function KeyInfo({ info }: { info: SshKeyInfo }): ReactNode {
  return (
    <>
      <Row label={t('ssh.type')}>{typeName(info)}</Row>
      {info.comment && <Row label={t('ssh.comment')}>{info.comment}</Row>}
      <Row label={t('ssh.fingerprint')} copy={info.fingerprint}>
        {info.fingerprint}
      </Row>
    </>
  )
}

/** The reason why an entry's settings give no key. */
function missing(key: SshKeyView): string {
  switch (key.problem) {
    case 'bad-settings':
      return t('ssh.badSettings')
    case 'on-disk':
      return t('ssh.onDisk')
    case 'missing':
      return t('ssh.missing', { name: key.settings?.attachment ?? '' })
    case 'no-file':
      return t('ssh.noFile')
    default:
      return t('ssh.none')
  }
}

function SshRead({ sshKey }: { sshKey: SshKeyView }): ReactNode {
  const docRev = useStore((s) => s.rev)
  const docId = useStore((s) => s.docId)
  const { settings } = sshKey
  const { info, error } = useSavedKey(sshKey.problem === null ? docId : null, sshKey.entry, docRev)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => setFailed(null), [sshKey.entry, docRev])
  if (!settings || sshKey.problem !== null) return <div className="empty-note">{missing(sshKey)}</div>
  if (error) return <div className="empty-note">{error}</div>
  if (!info) return null

  const run = (task: Promise<unknown>): void => {
    setBusy(true)
    setFailed(null)
    task.catch((err: unknown) => setFailed(errorMessage(err))).finally(() => setBusy(false))
  }
  const state = { ours: t('ssh.ours'), other: t('ssh.other'), absent: t('ssh.absent'), unknown: t('ssh.unknown') }[info.state]
  const when = settings.addAtOpen ? (settings.removeAtClose ? t('ssh.openClose') : t('ssh.openOnly')) : settings.removeAtClose ? t('ssh.closeOnly') : t('ssh.byHand')
  return (
    <>
      <KeyInfo info={info} />
      <Row label={t('ssh.state')}>{state}</Row>
      <Row label={t('ssh.when')}>{when}</Row>
      {(settings.confirm || settings.useLifetime) && (
        <Row label={t('ssh.limits')}>
          {[settings.confirm && t('ssh.confirmEach'), settings.useLifetime && t('ssh.lifetimeOf', { n: settings.lifetime })].filter(Boolean).join(', ')}
        </Row>
      )}
      {settings.destinations && <p className="hint">{t('ssh.destinations')}</p>}
      {info.oldEncryption && <p className="hint">{t('ssh.oldEncryption')}</p>}
      <div className="history-actions">
        {info.state === 'ours' || info.state === 'other' ? (
          <button className="button" disabled={busy} onClick={() => run(removeSshKey(sshKey.entry))}>
            {t('ssh.remove')}
          </button>
        ) : (
          <button className="button" disabled={busy || info.state !== 'absent' || settings.destinations} onClick={() => run(addSshKey(sshKey.entry))}>
            {busy ? t('ssh.adding') : t('ssh.add')}
          </button>
        )}
        <button className="button" onClick={() => void copyValue(info.publicKey, false, t('ssh.copied'))}>
          {t('ssh.copyPublic')}
        </button>
      </div>
      {failed && <div className="error">{failed}</div>}
    </>
  )
}

function SshEdit({ draft: d }: { draft: K.EntryDraft }): ReactNode {
  const settings = S.readSettings(d.attachments)
  const names = S.candidates(d.attachments)
  const s = settings ?? { ...S.newSettings(names.length === 1 ? names[0] : ''), use: false }
  const file = S.keyFile(d.attachments, s)
  const { info, error } = useKey(file, d.password, file)
  const set = (p: Partial<S.SshSettings>): void => updateDraft<K.EntryDraft>({ attachments: S.writeSettings(d.attachments, { ...s, ...p }) })
  const check = (key: 'use' | 'addAtOpen' | 'removeAtClose' | 'confirm' | 'useLifetime', label: string): ReactNode => (
    <label className="checkbox">
      <input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  )
  const unreadable = !settings && d.attachments.some((a) => a.name === S.SETTINGS_NAME)
  // A key that the settings name but that isn't there stays in the list, so nothing changes by itself.
  const lost = s.location === 'attachment' && s.attachment && !names.includes(s.attachment)
  return (
    <>
      {unreadable && <p className="hint">{t('ssh.badSettings')}</p>}
      {check('use', t('ssh.use'))}
      {s.use && (
        <>
          <label className="field">
            <div className="field-label">{t('ssh.file')}</div>
            <select value={s.location === 'attachment' ? s.attachment : ''} onChange={(e) => set({ location: 'attachment', attachment: e.target.value })}>
              {(s.location === 'file' || !s.attachment) && <option value="">{s.location === 'file' ? t('ssh.fileOnDisk') : t('ssh.choose')}</option>}
              {lost && <option value={s.attachment}>{t('ssh.missing', { name: s.attachment })}</option>}
              {names.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {!names.length && <p className="hint">{t('ssh.addFileFirst')}</p>}
          {error && <p className="hint">{error}</p>}
          {info && <KeyInfo info={info} />}
          {info?.encrypted && <p className="hint">{t('ssh.passphrase')}</p>}
          {info?.oldEncryption && <p className="hint">{t('ssh.oldEncryption')}</p>}
          {check('addAtOpen', t('ssh.addAtOpen'))}
          {check('removeAtClose', t('ssh.removeAtClose'))}
          {check('confirm', t('ssh.confirm'))}
          {check('useLifetime', t('ssh.useLifetime'))}
          {s.useLifetime && (
            <label className="field">
              <div className="field-label">{t('ssh.lifetime')}</div>
              <input
                type="text"
                inputMode="numeric"
                value={s.lifetime}
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/\D/g, ''))
                  if (n > 0 && n <= S.MAX_LIFETIME) set({ lifetime: n })
                }}
              />
            </label>
          )}
          {s.destinations && <p className="hint">{t('ssh.destinations')}</p>}
        </>
      )}
    </>
  )
}

/** The SSH tab. Shown, it gets the entry's key from the vault, for the agent (CR-057). */
export function SshTab({ entryId, draft }: { entryId: string; draft: K.EntryDraft | null }): ReactNode {
  const docId = useStore((s) => s.docId)
  const sshKey = useVault<SshKeyView>(docId && !draft ? { action: 'sshKey', doc: docId, entry: entryId } : null)
  if (draft) return <SshEdit draft={draft} />
  return sshKey ? <SshRead key={entryId} sshKey={sshKey} /> : null
}
