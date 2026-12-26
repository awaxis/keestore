/**
 * The browser extension's questions (CR-069), in their own small window at the mouse pointer. The page is given one
 * question at a time and sends the answer back; it never holds a password.
 */
import { setLanguage, t } from '@shared/i18n'
import type { BrowserQuestion } from '@shared/engine'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { T } from '../i18n'
import { Glyph, type GlyphName } from '../components/Icons'
import appIcon from '../assets/icon.png'

const api = window.keestoreQuestion

type Asked = Exclude<BrowserQuestion, { type: 'generate' }>
type Of<K extends Asked['type']> = Extract<Asked, { type: K }>
type Answer = (answer: unknown) => void

/** The question's frame: KeeStore's name, the title, Esc answers no. */
function Frame(props: { title: string; icon?: GlyphName; more: number; onClose: () => void; children: ReactNode }): ReactNode {
  const { onClose } = props
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    <div className="question-frame" role="dialog" aria-modal aria-label={props.title}>
      <div className="question-app">
        <img className="question-app-icon" src={appIcon} alt="" draggable={false} />
        <span>KeeStore</span>
        {props.more > 0 && <span className="question-more">{t('ext.moreWaiting', { n: props.more })}</span>}
      </div>
      <h2 className="question-title">
        {props.icon && <Glyph name={props.icon} size={20} />}
        {props.title}
      </h2>
      {props.children}
    </div>
  )
}

function Associate({ q, more, answer }: { q: Of<'associate'>; more: number; answer: Answer }): ReactNode {
  const [name, setName] = useState(q.suggested ?? '')
  const formId = useId()
  const taken = q.taken.includes(name.trim())
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (name.trim()) answer(name.trim())
  }
  return (
    <Frame title={t('ext.connectTitle')} more={more} onClose={() => answer(null)}>
      <p>
        <T k="ext.connectText" v={{ name: <b>{q.database || t('ext.thisDatabase')}</b> }} />
      </p>
      <form id={formId} className="form" onSubmit={submit}>
        <label className="field">
          <div className="field-label">{t('ext.connectName')}</div>
          <input autoFocus value={name} placeholder={t('ext.connectExample')} onChange={(e) => setName(e.target.value)} />
        </label>
        {taken && <p className="hint">{t('ext.connectTaken')}</p>}
      </form>
      <div className="modal-buttons">
        <span className="spacer" />
        <button type="button" className="button" onClick={() => answer(null)}>
          {t('ext.deny')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!name.trim()}>
          {t('ext.connect')}
        </button>
      </div>
    </Frame>
  )
}

function Access({ q, more, answer }: { q: Of<'access'>; more: number; answer: Answer }): ReactNode {
  const [checked, setChecked] = useState(() => new Set(q.entries.map((e) => e.id)))
  const [remember, setRemember] = useState(true)
  const toggle = (id: string, on: boolean): void => {
    const next = new Set(checked)
    if (on) next.add(id)
    else next.delete(id)
    setChecked(next)
  }
  const give = (allowSelected: boolean): void => {
    const allow = allowSelected ? q.entries.filter((e) => checked.has(e.id)).map((e) => e.id) : []
    const deny = q.entries.map((e) => e.id).filter((id) => !allow.includes(id))
    answer({ allow, deny, remember })
  }
  return (
    <Frame title={t('ext.accessTitle')} more={more} onClose={() => answer(null)}>
      <p>
        <T k="ext.accessText" n={q.entries.length} v={{ site: <b>{q.site}</b> }} />
      </p>
      <div className="access-list">
        {q.entries.map((e) => (
          <label key={e.id} className="checkbox">
            <input type="checkbox" checked={checked.has(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} />
            <span className="access-title">{e.title || t('ext.noTitle')}</span>
            {e.username && <span className="access-user">{e.username}</span>}
            {e.database && <span className="access-user">· {e.database}</span>}
            {e.expired && <span className="access-expired">{t('sidebar.expired')}</span>}
          </label>
        ))}
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        {t('ext.remember')}
      </label>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => give(false)}>
          {t('ext.deny')}
        </button>
        <button className="button primary" autoFocus disabled={!checked.size} onClick={() => give(true)}>
          {t('ext.allow')}
        </button>
      </div>
    </Frame>
  )
}

function Confirm(props: { title: string; more: number; children: ReactNode; action: string; answer: Answer }): ReactNode {
  return (
    <Frame title={props.title} more={props.more} onClose={() => props.answer(false)}>
      <p>{props.children}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => props.answer(false)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus onClick={() => props.answer(true)}>
          {props.action}
        </button>
      </div>
    </Frame>
  )
}

function PasskeyRegister({ q, more, answer }: { q: Of<'passkey-register'>; more: number; answer: Answer }): ReactNode {
  // A new entry unless the site's own passkey for this user exists: then replacing it is the likely wish.
  const [choice, setChoice] = useState<string>(() => q.entries.find((e) => e.hasPasskey)?.id ?? '')
  return (
    <Frame title={t('ext.passkeyNewTitle')} icon="passkey" more={more} onClose={() => answer(null)}>
      <p>
        <T k="ext.passkeyNewText" v={{ site: <b>{q.site}</b>, user: <b>{q.username || t('ext.noName')}</b> }} />
      </p>
      {q.database && <p className="hint">{t('ext.passkeyDatabase', { database: q.database })}</p>}
      {q.entries.length > 0 && (
        <>
          <p>{t('ext.passkeyIn')}</p>
          <div className="access-list">
            <label className="checkbox">
              <input type="radio" name="passkey-target" checked={choice === ''} onChange={() => setChoice('')} />
              <span className="access-title">{t('ext.passkeyNewEntry')}</span>
            </label>
            {q.entries.map((e) => (
              <label key={e.id} className="checkbox">
                <input type="radio" name="passkey-target" checked={choice === e.id} onChange={() => setChoice(e.id)} />
                <span className="access-title">{e.title || t('ext.noTitle')}</span>
                {e.username && <span className="access-user">{e.username}</span>}
                {e.hasPasskey && <span className="access-user">· {t('ext.passkeyReplace')}</span>}
              </label>
            ))}
          </div>
        </>
      )}
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => answer(null)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus onClick={() => answer({ entryId: choice || null })}>
          {t('ext.passkeyCreate')}
        </button>
      </div>
    </Frame>
  )
}

function PasskeyGet({ q, more, answer }: { q: Of<'passkey-get'>; more: number; answer: Answer }): ReactNode {
  const [choice, setChoice] = useState(q.entries[0]?.id ?? '')
  return (
    <Frame title={t('ext.passkeyUseTitle')} icon="passkey" more={more} onClose={() => answer(null)}>
      <p>
        <T k="ext.passkeyUseText" n={q.entries.length} v={{ site: <b>{q.site}</b> }} />
      </p>
      <div className="access-list">
        {q.entries.map((e) => (
          <label key={e.id} className="checkbox">
            <input type="radio" name="passkey-use" checked={choice === e.id} onChange={() => setChoice(e.id)} />
            <span className="access-title">{e.username || e.title || t('ext.noName')}</span>
            {e.username && e.title && <span className="access-user">{e.title}</span>}
            {e.database && <span className="access-user">· {e.database}</span>}
          </label>
        ))}
      </div>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => answer(null)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus disabled={!choice} onClick={() => answer(choice)}>
          {t('ext.passkeyUse')}
        </button>
      </div>
    </Frame>
  )
}

function Question({ q, more, answer }: { q: Asked; more: number; answer: Answer }): ReactNode {
  switch (q.type) {
    case 'associate':
      return <Associate q={q} more={more} answer={answer} />
    case 'access':
      return <Access q={q} more={more} answer={answer} />
    case 'update-login':
      return (
        <Confirm title={t('ext.updateTitle')} more={more} action={t('ext.update')} answer={answer}>
          {q.login === q.oldLogin ? (
            <T k="ext.updateText" v={{ title: <b>{q.title || t('ext.noTitle')}</b> }} />
          ) : (
            <T k="ext.updateBoth" v={{ title: <b>{q.title || t('ext.noTitle')}</b>, old: <b>{q.oldLogin || t('ext.noName')}</b>, new: <b>{q.login || t('ext.noName')}</b> }} />
          )}
        </Confirm>
      )
    case 'create-group':
      return (
        <Confirm title={t('ext.groupTitle')} more={more} action={t('create')} answer={answer}>
          <T k="ext.groupText" v={{ path: <b>{q.path}</b> }} />
        </Confirm>
      )
    case 'passkey-register':
      return <PasskeyRegister q={q} more={more} answer={answer} />
    case 'passkey-get':
      return <PasskeyGet q={q} more={more} answer={answer} />
  }
}

export function QuestionApp(): ReactNode {
  const [shown, setShown] = useState<{ key: number; question: BrowserQuestion; more: number } | null>(null)
  const [, setLang] = useState('')
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void api.language().then((language) => {
      setLanguage(language, api.systemLocale)
      setLang(language)
    })
    return api.onShow(setShown)
  }, [])

  // The window takes the height of what it shows.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const report = (): void => api.resize(el.getBoundingClientRect().height)
    report()
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const q = shown?.question
  return (
    <div ref={root} className="question-root">
      {shown && q && q.type !== 'generate' && (
        // Keyed by the question, so the next one never inherits this one's choices.
        <Question key={shown.key} q={q} more={shown.more} answer={(a) => api.answer(shown.key, a)} />
      )}
    </div>
  )
}
