/**
 * Versions… of a hosted database (CR-100): each can be opened read only, restored, or saved as a file. Restoring makes a
 * new version of an earlier one: the others stay, so it can be undone the same way.
 */
import { formatDate, t } from '@shared/i18n'
import type { HostedVersion } from '@shared/hosted'
import { useEffect, useState, type ReactNode } from 'react'
import { editedHere, errorMessage, saveVersionAs, showOpenFile, showToast, useStore, type Modal } from '../store'
import { hostedProblemText } from '../hostedText'
import { useAsk } from './HostedDialogs'
import { formatSize } from './Inspector'
import { Dialog } from './Modals'

export function HostedVersions({ location, name, back }: { location: string; name: string; back?: Modal }): ReactNode {
  const [versions, setVersions] = useState<HostedVersion[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [chosen, setChosen] = useState<number | null>(null)
  const [sure, setSure] = useState(false)
  const { busy, error, ask } = useAsk()
  const end = (): void => useStore.setState({ modal: back ?? null })

  useEffect(() => {
    let current = true
    void window.keestore.hostedVersions(location).then((r) => {
      if (!current) return
      if (!r.ok) return setProblem(hostedProblemText(r.problem, r.cause))
      setVersions(r.value)
      setChosen(r.value[0]?.number ?? null)
    })
    return () => {
      current = false
    }
  }, [location])

  const version = versions?.find((v) => v.number === chosen) ?? null
  const latest = version !== null && version === versions?.[0]
  const choose = (n: number): void => {
    setChosen(n)
    setSure(false)
    setProblem(null)
  }
  const open = (): void => {
    useStore.setState({ modal: null })
    showOpenFile(version!.location)
  }
  const save = async (): Promise<void> => {
    setProblem(null)
    try {
      await saveVersionAs(version!.location)
    } catch (err) {
      setProblem(errorMessage(err))
    }
  }
  const restore = async (): Promise<void> => {
    // Edits not saved started from the version it replaces: merged later, they would bring all of it back.
    if (editedHere(location)) return setProblem(t('hosted.problem.unsent'))
    if (!sure) return setSure(true)
    const ok = await ask(() => window.keestore.hostedRestore(location, version!.number))
    setSure(false)
    if (!ok) return
    showToast(t('hosted.restored', { n: version!.number }), 5000)
    end()
  }
  const move = (step: number): void => {
    const i = versions!.findIndex((v) => v.number === chosen) + step
    if (!versions![i]) return
    choose(versions![i].number)
    document.getElementById(`version-${versions![i].number}`)?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <Dialog title={t('hosted.versionsTitle', { name })} icon="cloud" className="hosted-dialog hosted-versions" wide onClose={end}>
      {versions ? (
        <div
          className="version-list"
          role="listbox"
          aria-label={t('hosted.versionsTitle', { name })}
          aria-activedescendant={chosen === null ? undefined : `version-${chosen}`}
          tabIndex={0}
          autoFocus
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
            e.preventDefault()
            move(e.key === 'ArrowDown' ? 1 : -1)
          }}
        >
          {versions.map((v, i) => (
            <div key={v.number} id={`version-${v.number}`} role="option" aria-selected={v.number === chosen} className={`version-row${v.number === chosen ? ' selected' : ''}`} onClick={() => choose(v.number)} onDoubleClick={open}>
              <span className="version-number">{v.number}</span>
              <span className="version-date">{formatDate(new Date(v.created))}</span>
              <span className="version-device">
                {v.device ?? ''}
                {v.restoredFrom !== null && <span className="version-note"> · {t('hosted.restoredFrom', { n: v.restoredFrom })}</span>}
              </span>
              <span className="version-size">{formatSize(v.size)}</span>
              <span className="version-latest">{i === 0 ? t('hosted.latest') : ''}</span>
            </div>
          ))}
        </div>
      ) : (
        !problem && <p className="hint">{t('account.loading')}</p>
      )}
      <p className={`hint${sure ? ' warning' : ''}`}>{sure ? t('hosted.restoreSure', { n: chosen ?? 0 }) : t('hosted.versionsText')}</p>
      {(problem ?? error) && <div className="error">{problem ?? error}</div>}
      <div className="modal-buttons">
        <button type="button" className="button" disabled={!version} onClick={open}>
          {t('hosted.openVersion')}
        </button>
        <button type="button" className="button" disabled={!version} onClick={() => void save()}>
          {t('hosted.saveVersion')}
        </button>
        <button type="button" className={`button${sure ? ' danger' : ''}`} disabled={!version || latest || busy} onClick={() => void restore()}>
          {sure ? t('hosted.restore') : t('hosted.restoreMore')}
        </button>
        <span className="spacer" />
        <button type="button" className="button primary" onClick={end}>
          {t('close')}
        </button>
      </div>
    </Dialog>
  )
}
