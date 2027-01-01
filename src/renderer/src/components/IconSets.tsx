import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import { ICON_SET_LIMITS, type IconSet, type SetIcon } from '@shared/iconSets'
import type { CustomIconView } from '@shared/engine'
import { readIconSet } from '../iconSetFile'
import { errorMessage } from '../store'
import { useVault } from '../vaultLink'
import { customIconUrl, toIconPng } from './Icons'
import { Dialog } from './Modals'
import { showIconSet, SUGGESTED_SET } from './iconPickerState'

function Preview({ icons, max }: { icons: readonly (SetIcon | CustomIconView)[]; max: number }): ReactNode {
  return (
    <div className="icon-strip">
      {icons.slice(0, max).map((i) => (
        <img key={i.id} src={customIconUrl(i.data)} width={20} height={20} alt={i.name} title={i.name} draggable={false} className="custom-icon" />
      ))}
      {icons.length > max && <span className="hint">+{icons.length - max}</span>}
    </div>
  )
}

function SetCard(props: { name: string; about: string; icons: readonly (SetIcon | CustomIconView)[]; onRemove?: () => void }): ReactNode {
  return (
    <div className="icon-set-card">
      <div className="input-row">
        <div className="icon-set-text">
          <strong>{props.name}</strong>
          <div className="hint">{props.about}</div>
        </div>
        <span className="spacer" />
        {props.onRemove && (
          <button className="button" onClick={props.onRemove}>
            {t('sets.remove')}
          </button>
        )}
      </div>
      <Preview icons={props.icons} max={17} />
    </div>
  )
}

const aboutSet = (s: IconSet): string => [s.author || t('sets.unknownAuthor'), s.licence || t('sets.unknownLicence'), s.version && t('sets.versionShort', { version: s.version }), t('sets.icons', { n: s.icons.length })].filter(Boolean).join(' · ')

/** Settings → Icon Sets (CR-093). */
export function IconSetsSettings(): ReactNode {
  const suggested = useVault<CustomIconView[]>({ action: 'suggestedIcons' }) ?? []
  const [sets, setSets] = useState<IconSet[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [found, setFound] = useState<IconSet | null>(null)
  const [removing, setRemoving] = useState<IconSet | null>(null)
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    void window.keestore.iconSets().then((s) => shown.current && setSets(s), (err: unknown) => shown.current && setError(errorMessage(err)))
    return () => {
      shown.current = false
    }
  }, [])

  const choose = async (): Promise<void> => {
    setError(null)
    setReading(true)
    try {
      const file = await window.keestore.openIconSetDialog()
      const set = file && (await readIconSet(file.name, file.data, (image) => toIconPng(image, ICON_SET_LIMITS.pixels, true)))
      if (shown.current) setFound(set)
    } catch (err) {
      if (shown.current) setError(errorMessage(err))
    } finally {
      if (shown.current) setReading(false)
    }
  }
  const change = async (what: Promise<IconSet[]>): Promise<void> => {
    setFound(null)
    setRemoving(null)
    try {
      setSets(await what)
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  const replaced = found && sets.find((s) => s.id === found.id)

  return (
    <div className="form icon-sets">
      <p className="hint">{t('sets.text', { max: ICON_SET_LIMITS.icons })}</p>
      <div className="input-row">
        <button className="button" disabled={reading} onClick={() => void choose()}>
          {t('sets.install')}
        </button>
      </div>
      {error && <div className="error">{error}</div>}
      {/* Only the sets scroll: what is above stays in sight. */}
      <div className="form icon-set-list">
        <SetCard name={t('sets.builtIn')} about={t('sets.icons', { n: suggested.length })} icons={suggested} />
        {sets.map((s) => (
          <SetCard key={s.id} name={s.name} about={aboutSet(s)} icons={s.icons} onRemove={() => setRemoving(s)} />
        ))}
      </div>

      {/* Outside the Settings dialog: one that was moved would hold them inside it. */}
      {found &&
        createPortal(
          <Dialog title={t(replaced ? 'sets.replaceTitle' : 'sets.installTitle')} onClose={() => setFound(null)}>
            <dl className="icon-set-facts">
              <dt>{t('sets.name')}</dt>
              <dd>{found.name}</dd>
              <dt>{t('sets.author')}</dt>
              <dd>{found.author || t('sets.unknown')}</dd>
              <dt>{t('sets.licence')}</dt>
              <dd>{found.licence || t('sets.unknown')}</dd>
              {found.version && (
                <>
                  <dt>{t('sets.version')}</dt>
                  <dd>{found.version}</dd>
                </>
              )}
              <dt>{t('icons.count')}</dt>
              <dd>{found.icons.length}</dd>
            </dl>
            <Preview icons={found.icons} max={ICON_SET_LIMITS.icons} />
            {replaced && <p>{t('sets.replaceText', { about: aboutSet(replaced) })}</p>}
            <div className="modal-buttons">
              <span className="spacer" />
              <button className="button" onClick={() => setFound(null)}>
                {t('cancel')}
              </button>
              <button
                className="button primary"
                autoFocus
                onClick={() => {
                  showIconSet(found.id)
                  void change(window.keestore.installIconSet(found))
                }}
              >
                {t(replaced ? 'sets.replaceButton' : 'sets.installButton')}
              </button>
            </div>
          </Dialog>,
          document.body
        )}
      {removing &&
        createPortal(
          <Dialog title={t('sets.removeTitle', { name: removing.name })} onClose={() => setRemoving(null)}>
            <p>{t('sets.removeText')}</p>
            <div className="modal-buttons">
              <span className="spacer" />
              <button className="button" autoFocus onClick={() => setRemoving(null)}>
                {t('cancel')}
              </button>
              <button
                className="button danger"
                onClick={() => {
                  showIconSet(SUGGESTED_SET, removing.id)
                  void change(window.keestore.removeIconSet(removing.id))
                }}
              >
                {t('sets.removeButton')}
              </button>
            </div>
          </Dialog>,
          document.body
        )}
    </div>
  )
}
