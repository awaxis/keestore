/**
 * Hosted databases (CR-100): Open from Account…, Copy to Account…, and the choice of where a new database goes. The
 * databases are encrypted before they are sent and decrypted here: the service never has their master key.
 */
import { formatDate, t } from '@shared/i18n'
import { HOSTED_NAME_MAX, type HostedList, type HostedProblem } from '@shared/hosted'
import type { DocInfo, SettingsView } from '@shared/engine'
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import { copyToAccount, errorMessage, fileName, showOpenFile, useStore, type Modal } from '../store'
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

/** The account's databases, asked when the dialog opens. */
function useListing(asked: boolean): Listing {
  const [state, setState] = useState<Listing>({ list: null, problem: null })
  useEffect(() => {
    if (!asked) return
    let current = true
    setState({ list: null, problem: null })
    void window.keestore.hostedList().then((r) => current && setState(r.ok ? { list: r.value, problem: null } : { list: null, problem: { kind: r.problem, text: hostedProblemText(r.problem, r.cause) } }))
    return () => {
      current = false
    }
  }, [asked])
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
  const { list, problem } = useListing(true)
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
                <li key={d.location}>
                  <button type="button" className="recent-row" onClick={() => open(d.location)}>
                    <span className="recent-name">{d.name}</span>
                    {d.saved && (
                      <span className="recent-path">
                        {d.device ? t('hosted.savedBy', { date: formatDate(new Date(d.saved)), device: d.device }) : t('hosted.savedOn', { date: formatDate(new Date(d.saved)) })} · {formatSize(d.size)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{list.max === 0 ? t('hosted.problem.plan') : list.online ? t('hosted.none') : t('hosted.noneHere')}</p>
          )}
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

export function CopyToAccount({ doc }: { doc: string }): ReactNode {
  const room = useAccountRoom(true)
  const facts = useVault<SettingsView>({ action: 'settings', doc })
  const docs = useVault<DocInfo[]>({ action: 'docs' })
  const filePath = useStore((s) => s.filePath)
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
        <p className="hint">{t('hosted.copiedText')}</p>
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
        <p className="hint">{t('hosted.copyText')}</p>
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
