/**
 * .passkey files (CR-067): what can't be imported, whether to replace an entry's passkey, and the warning before a
 * passkey is written to a file. The window sees each file's site and user name, never its key.
 */
import { t } from '@shared/i18n'
import { useState, type ReactNode } from 'react'
import type { ItemInfo, PasskeyFileProblem, PasskeysLoaded } from '@shared/engine'
import { dropPasskeys, importPasskeys, runPasskeyExport, runPasskeyImport, useStore } from '../store'
import { Dialog } from './Modals'

const close = (): void => useStore.setState({ modal: null })

const PROBLEMS: Record<PasskeyFileProblem, () => string> = {
  'not-json': () => t('passkey.problem.notJson'),
  missing: () => t('passkey.problem.missing'),
  'relying-party': () => t('passkey.problem.relyingParty'),
  'credential-id': () => t('passkey.problem.credentialId'),
  'user-handle': () => t('passkey.problem.userHandle'),
  key: () => t('passkey.problem.key'),
  'too-big': () => t('passkey.problem.tooBig'),
  unreadable: () => t('passkey.problem.unreadable')
}

/**
 * Asked when some files can't be imported, or when the one read would replace an entry's passkey. `entryId`: the
 * entry it goes onto; Add as New Entry puts it in the selected group instead.
 */
export function PasskeyImport({ loaded, doc, entryId, replaces }: { loaded: PasskeysLoaded; doc: string; entryId: string | null; replaces: boolean }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const good = loaded.files.filter((f) => !f.problem)
  const bad = loaded.files.filter((f) => f.problem)
  const cancel = (): void => {
    dropPasskeys(loaded.token)
    close()
  }
  const run = async (onto: string | null): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await runPasskeyImport(loaded, doc, onto)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  const title = !good.length ? t('passkey.importNone') : replaces ? t('passkey.replaceTitle') : t('passkey.importTitle')
  return (
    <Dialog title={title} icon="passkey" onClose={cancel} className="passkey-import">
      {replaces && good.length === 1 && <p>{t('passkey.replaceText', { site: good[0].relyingParty, user: good[0].username || t('passkey.noUser') })}</p>}
      {!replaces && good.length > 0 && <p>{t('passkey.importText', { n: good.length })}</p>}
      {bad.length > 0 && (
        <>
          <p>{t('passkey.badFiles', { n: bad.length })}</p>
          <ul className="passkey-problems">
            {bad.map((f, i) => (
              <li key={i}>
                <span className="name">{f.name}</span>
                {t('passkey.problemSeparator')}
                {PROBLEMS[f.problem!]()}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="modal-buttons">
        <span className="spacer" />
        {good.length ? (
          <>
            <button className="button" onClick={cancel} disabled={busy}>
              {t('cancel')}
            </button>
            {replaces ? (
              <>
                <button className="button" onClick={() => void run(null)} disabled={busy}>
                  {t('passkey.addAsNew')}
                </button>
                <button className="button primary" onClick={() => void run(entryId)} disabled={busy} autoFocus>
                  {t('passkey.replace')}
                </button>
              </>
            ) : (
              <button className="button primary" onClick={() => void run(entryId)} disabled={busy} autoFocus>
                {t('passkey.importButton', { n: good.length })}
              </button>
            )}
          </>
        ) : (
          <button className="button primary" onClick={cancel} autoFocus>
            {t('ok')}
          </button>
        )}
      </div>
    </Dialog>
  )
}

/** Export Passkey…: the file holds the private key, unencrypted. */
export function PasskeyExport({ doc, entryId }: { doc: string; entryId: string }): ReactNode {
  return (
    <Dialog title={t('passkey.exportTitle')} icon="passkey">
      <p>{t('passkey.exportText')}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close} autoFocus>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={() => void runPasskeyExport(doc, entryId)}>
          {t('passkey.exportButton')}
        </button>
      </div>
    </Dialog>
  )
}

/** Import Passkey… with several entries selected: the user picks the one that gets it, then the file. */
export function PasskeyTarget({ entries }: { entries: ItemInfo[] }): ReactNode {
  const [chosen, setChosen] = useState(entries[0].id)
  const go = (): void => {
    close()
    void importPasskeys(null, chosen)
  }
  return (
    <Dialog title={t('passkey.chooseTitle')} icon="passkey" className="passkey-target">
      <p>{t('passkey.chooseText')}</p>
      <div className="passkey-choices" role="radiogroup">
        {entries.map((e) => (
          <label key={e.id} className="checkbox">
            <input type="radio" name="passkey-target" checked={chosen === e.id} onChange={() => setChosen(e.id)} />
            {e.name || t('untitled')}
          </label>
        ))}
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={close}>
          {t('cancel')}
        </button>
        <button className="button primary" onClick={go} autoFocus>
          {t('passkey.chooseButton')}
        </button>
      </div>
    </Dialog>
  )
}
