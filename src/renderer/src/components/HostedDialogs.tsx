/**
 * Hosted databases (CR-100): Open from Account…, Copy to Account…, and the choice of where a new database goes. The
 * databases are encrypted before they are sent and decrypted here: the service never has their master key.
 */
import { formatDate, t } from '@shared/i18n'
import { HOSTED_NAME_MAX, type HostedDeleted, type HostedList, type HostedProblem, type HostedResult } from '@shared/hosted'
import type { DocInfo, SettingsView } from '@shared/engine'
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { copyToAccount, editedHere, errorMessage, fileName, hostedMenu, hostedState, showOpenFile, showToast, useStore, type Modal } from '../store'
import { hostedProblemText } from '../hostedText'
import { isStrong } from '../kdbx/database'
import { useVault } from '../vaultLink'
import { formatSize } from './Inspector'
import { Glyph } from './Icons'
import { Dialog } from './Modals'

const close = (): void => useStore.setState({ modal: null })

interface Listing {
  list: HostedList | null
  problem: { kind: HostedProblem; text: string } | null
}

/** The account's databases, asked when the dialog opens, and again when `round` changes. */
function useListing(asked: boolean, round = 0): Listing {
  const [state, setState] = useState<Listing>({ list: null, problem: null })
  useEffect(() => {
    if (!asked) return
    let current = true
    // Asked again: what was shown stays until the answer.
    if (!round) setState({ list: null, problem: null })
    void window.keestore.hostedList().then((r) => current && setState(r.ok ? { list: r.value, problem: null } : { list: null, problem: { kind: r.problem, text: hostedProblemText(r.problem, r.cause) } }))
    return () => {
      current = false
    }
  }, [asked, round])
  return state
}

/** Whether the account can take one more database, and why not. */
export interface AccountRoom {
  free: boolean
  reason: string | null
  signedOut: boolean
  account: string | null
}

export function useAccountRoom(asked: boolean): AccountRoom {
  const { list, problem } = useListing(asked)
  if (problem) return { free: false, reason: problem.text, signedOut: problem.kind === 'signed-out', account: null }
  if (!list) return { free: false, reason: null, signedOut: false, account: null }
  const reason = !list.online
    ? t('hosted.problem.offline')
    : list.max === 0 || list.readOnly
      ? t('hosted.problem.plan')
      : list.max !== null && list.databases.length >= list.max
        ? t('hosted.problem.full', { n: list.max })
        : null
  return { free: reason === null, reason, signedOut: false, account: list.account }
}

/** Settings → Account, then the dialog it came from. */
const SignIn = ({ back }: { back: Modal }): ReactNode => (
  <button type="button" className="button" onClick={() => useStore.setState({ modal: { type: 'preferences', tab: 'account', back } })}>
    {t('share.signIn')}
  </button>
)

function Room({ room, back }: { room: AccountRoom; back: Modal }): ReactNode {
  if (room.reason)
    return (
      <div className="input-row hosted-reason">
        <p className="hint warning">{room.reason}</p>
        {room.signedOut && <SignIn back={back} />}
      </div>
    )
  return <p className="hint">{room.account ? t('hosted.in', { account: room.account }) : t('account.loading')}</p>
}

/** New Database: a file, or the account. */
export function PlaceChoice(props: { inAccount: boolean; onChange: (inAccount: boolean) => void; room: AccountRoom; back: Modal }): ReactNode {
  return (
    <div className="field">
      <label>
        <div className="field-label">{t('hosted.where')}</div>
        <select value={props.inAccount ? 'account' : 'file'} onChange={(e) => props.onChange(e.target.value === 'account')}>
          <option value="file">{t('hosted.whereFile')}</option>
          <option value="account">{t('hosted.whereAccount')}</option>
        </select>
      </label>
      {props.inAccount && <Room room={props.room} back={props.back} />}
    </div>
  )
}

/** What only the user can take care of. */
export function HostedAdvice({ keyFile, weak }: { keyFile: boolean; weak: boolean }): ReactNode {
  return (
    <>
      {weak && <p className="hint warning">{t('hosted.weakPassword')}</p>}
      {keyFile && <p className="hint warning">{t('hosted.keyFile')}</p>}
      <p className="hint">{t('hosted.encrypted')}</p>
    </>
  )
}

export function OpenHosted(): ReactNode {
  const [round, setRound] = useState(0)
  const { list, problem } = useListing(true, round)
  const open = (location: string): void => {
    close()
    showOpenFile(location)
  }
  return (
    <Dialog title={t('hosted.openTitle')} icon="cloud" className="hosted-dialog">
      {problem ? (
        <div className="input-row hosted-reason">
          <p className="hint warning">{problem.text}</p>
          {problem.kind === 'signed-out' && <SignIn back={{ type: 'open-hosted' }} />}
        </div>
      ) : !list ? (
        <p className="hint">{t('account.loading')}</p>
      ) : (
        <>
          <p className="hint">{list.account}</p>
          {!list.online && <p className="hint warning">{t('hosted.openOffline')}</p>}
          {list.readOnly && list.databases.length > 0 && <p className="hint warning">{t('hosted.tip.readOnly')}</p>}
          {list.databases.length > 0 ? (
            <ul className="hosted-list">
              {list.databases.map((d) => (
                <li key={d.location} onContextMenu={(e) => { e.preventDefault(); if (list.online) void hostedMenu(d.location, d.name, undefined, { type: 'open-hosted' }) }}>
                  <button type="button" className="recent-row" onClick={() => open(d.location)}>
                    <span className="recent-name">{d.name}</span>
                    {d.saved && (
                      <span className="recent-path">
                        {d.device ? t('hosted.savedBy', { date: formatDate(new Date(d.saved)), device: d.device }) : t('hosted.savedOn', { date: formatDate(new Date(d.saved)) })} · {formatSize(d.size)}
                      </span>
                    )}
                  </button>
                  {list.online && (
                    <button
                      type="button"
                      className="icon-button"
                      title={t('hosted.more', { name: d.name })}
                      aria-label={t('hosted.more', { name: d.name })}
                      aria-haspopup="menu"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect()
                        void hostedMenu(d.location, d.name, { x: r.left, y: r.bottom + 2 }, { type: 'open-hosted' })
                      }}
                    >
                      <Glyph name="more" size={16} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>{list.max === 0 ? t('hosted.problem.plan') : list.online ? t('hosted.none') : t('hosted.noneHere')}</p>
          )}
          {list.deleted.length > 0 && <Deleted deleted={list.deleted} onChanged={() => setRound(round + 1)} />}
        </>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}

/** Something asked of the service from a dialog: busy meanwhile, and why it failed. */
export function useAsk(): { busy: boolean; error: string | null; ask: (run: () => Promise<HostedResult<true>>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ask = async (run: () => Promise<HostedResult<true>>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    const r = await run()
    setBusy(false)
    if (!r.ok) setError(hostedProblemText(r.problem, r.cause))
    return r.ok
  }
  return { busy, error, ask }
}

/** Deleted databases, until they go for good. */
function Deleted({ deleted, onChanged }: { deleted: HostedDeleted[]; onChanged: () => void }): ReactNode {
  const { busy, error, ask } = useAsk()
  /** Delete Now, asked a second time in its place. */
  const [sure, setSure] = useState<string | null>(null)
  const run = async (what: () => Promise<HostedResult<true>>): Promise<void> => {
    if (await ask(what)) onChanged()
    setSure(null)
  }
  return (
    <div className="hosted-deleted">
      <div className="recent-title">{t('hosted.deletedTitle')}</div>
      <ul className="hosted-list">
        {deleted.map((d) => (
          <li key={d.location}>
            <div className="recent-row">
              <span className="recent-name">{d.name}</span>
              <span className="recent-path">{sure === d.location ? t('hosted.deleteNowSure') : t('hosted.goes', { date: formatDate(new Date(d.goes)) })}</span>
            </div>
            {sure === d.location ? (
              <>
                <button type="button" className="button" onClick={() => setSure(null)}>
                  {t('cancel')}
                </button>
                <button type="button" className="button danger" disabled={busy} onClick={() => void run(() => window.keestore.hostedDelete(d.location, true))}>
                  {t('hosted.deleteNow')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="button" disabled={busy} onClick={() => void run(() => window.keestore.hostedUndelete(d.location))}>
                  {t('hosted.bringBack')}
                </button>
                <button type="button" className="icon-button" title={t('hosted.deleteNowMore')} aria-label={t('hosted.deleteNowMore')} disabled={busy} onClick={() => setSure(d.location)}>
                  <Glyph name="delete" size={15} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {error && <div className="error">{error}</div>}
    </div>
  )
}

interface Of {
  location: string
  name: string
  back?: Modal
}

export function RenameHosted({ location, name: now, back }: Of): ReactNode {
  const [name, setName] = useState(now)
  const { busy, error, ask } = useAsk()
  const formId = useId()
  const end = (): void => useStore.setState({ modal: back ?? null })
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !name.trim()) return
    if (name.trim() === now || (await ask(() => window.keestore.hostedRename(location, name)))) end()
  }
  return (
    <Dialog title={t('hosted.renameTitle')} icon="cloud" className="hosted-dialog" onClose={end}>
      <form id={formId} className="form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <div className="field-label">{t('name')}</div>
          <input autoFocus value={name} maxLength={HOSTED_NAME_MAX} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="hint">{t('hosted.renameText')}</p>
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={end}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={busy || !name.trim()}>
          {t('hosted.rename')}
        </button>
      </div>
    </Dialog>
  )
}

export function DeleteHosted({ location, name, back }: Of): ReactNode {
  const { busy, error, ask } = useAsk()
  const unsent = useStore((s) => hostedState(s.hosted, location)?.unsent === true)
  const end = (): void => useStore.setState({ modal: back ?? null })
  const run = async (): Promise<void> => {
    if (!(await ask(() => window.keestore.hostedDelete(location, false)))) return
    showToast(t('hosted.deletedToast', { name }), 5000)
    end()
  }
  return (
    <Dialog title={t('hosted.deleteTitle', { name })} icon="cloud" className="hosted-dialog" onClose={end}>
      <p>{t('hosted.deleteText')}</p>
      {(unsent || editedHere(location)) && <p className="hint warning">{t('hosted.deleteUnsent')}</p>}
      {error && <div className="error">{error}</div>}
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" autoFocus onClick={end}>
          {t('cancel')}
        </button>
        <button type="button" className="button danger" disabled={busy} onClick={() => void run()}>
          {t('delete')}
        </button>
      </div>
    </Dialog>
  )
}

export function CopyToAccount({ doc }: { doc: string }): ReactNode {
  const room = useAccountRoom(true)
  const facts = useVault<SettingsView>({ action: 'settings', doc })
  const docs = useVault<DocInfo[]>({ action: 'docs' })
  const filePath = useStore((s) => s.filePath)
  /** Deleted from the account: its copy here goes back as a new one. */
  const gone = useStore((s) => hostedState(s.hosted, s.filePath)?.status === 'gone')
  const [typed, setTyped] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<string | null>(null)
  const formId = useId()
  const name = typed ?? (docs?.find((d) => d.doc === doc)?.title.trim() || fileName(filePath).replace(/\.kdbx$/i, ''))

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy || !room.free || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      setMade(await copyToAccount(doc, name))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (made)
    return (
      <Dialog title={t('hosted.copyTitle')} icon="cloud" className="hosted-dialog">
        <p>{t('hosted.copied', { name: fileName(made) })}</p>
        <p className="hint">{t(gone ? 'hosted.copiedGone' : 'hosted.copiedText')}</p>
        <div className="modal-buttons">
          <span className="spacer" />
          <button type="button" className="button" onClick={close}>
            {t('close')}
          </button>
          <button
            type="button"
            className="button primary"
            autoFocus
            onClick={() => {
              close()
              showOpenFile(made)
            }}
          >
            {t('hosted.openCopy')}
          </button>
        </div>
      </Dialog>
    )
  return (
    <Dialog title={t('hosted.copyTitle')} icon="cloud" className="hosted-dialog">
      <form id={formId} className="form" onSubmit={(e) => void submit(e)}>
        <label className="field">
          <div className="field-label">{t('name')}</div>
          <input autoFocus value={name} maxLength={HOSTED_NAME_MAX} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <Room room={room} back={{ type: 'copy-to-account', doc }} />
        <p className="hint">{t(gone ? 'hosted.copyGone' : 'hosted.copyText')}</p>
        {facts && !isStrong(facts.settings, facts.kdbx4) && <p className="hint warning">{t('hosted.copyStronger')}</p>}
        <HostedAdvice keyFile={facts?.keyFile === true} weak={false} />
        {error && <div className="error">{error}</div>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={busy || !room.free || !name.trim()}>
          {busy && <Glyph name="saving" size={13} />} {busy ? t('hosted.copying') : t('hosted.copyButton')}
        </button>
      </div>
    </Dialog>
  )
}

/** The databases with changes the account doesn't have, once they were tried again. Null meanwhile. */
export function useUnsent(): string[] | null {
  const [names, setNames] = useState<string[] | null>(null)
  useEffect(() => {
    void window.keestore.hostedSend().then(setNames, () => setNames([]))
  }, [])
  return names
}

/** Signing out deletes the copies kept here: said first, with the changes that would be lost. */
export function SignOutCopies({ unsent }: { unsent: string[] | null }): ReactNode {
  const copies = useStore((s) => s.hosted.databases.length > 0)
  if (!copies) return null
  return (
    <>
      <p className="hint">{t('hosted.signOutCopies')}</p>
      {unsent && unsent.length > 0 && <div className="error">{t('hosted.signOutUnsent', { names: unsent.join(', ') })}</div>}
    </>
  )
}
