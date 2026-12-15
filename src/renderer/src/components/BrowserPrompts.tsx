import { t } from '@shared/i18n'
import { T } from '../i18n'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useStore, type BrowserPrompt } from '../store'
import { Glyph } from './Icons'
import { Dialog, Generator } from './Modals'

function Associate({ prompt: { database, taken: names, resolve } }: { prompt: Extract<BrowserPrompt, { type: 'associate' }> }): ReactNode {
  const [name, setName] = useState('')
  const formId = useId()
  const taken = names.includes(name.trim())
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (name.trim()) resolve(name.trim())
  }
  return (
    <Dialog title={t('ext.connectTitle')} onClose={() => resolve(null)}>
      <p>
        <T k="ext.connectText" v={{ name: <b>{database || t('ext.thisDatabase')}</b> }} />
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
        <button type="button" className="button" onClick={() => resolve(null)}>
          {t('ext.deny')}
        </button>
        <button type="submit" form={formId} className="button primary" disabled={!name.trim()}>
          {t('ext.connect')}
        </button>
      </div>
    </Dialog>
  )
}

function Access({ prompt }: { prompt: Extract<BrowserPrompt, { type: 'access' }> }): ReactNode {
  const [checked, setChecked] = useState(() => new Set(prompt.entries.map((e) => e.id)))
  const [remember, setRemember] = useState(true)
  const toggle = (id: string, on: boolean): void => {
    const next = new Set(checked)
    if (on) next.add(id)
    else next.delete(id)
    setChecked(next)
  }
  const answer = (allowSelected: boolean): void => {
    const allow = allowSelected ? prompt.entries.filter((e) => checked.has(e.id)).map((e) => e.id) : []
    const deny = prompt.entries.map((e) => e.id).filter((id) => !allow.includes(id))
    prompt.resolve({ allow, deny, remember })
  }
  return (
    <Dialog title={t('ext.accessTitle')} onClose={() => prompt.resolve(null)}>
      <p>
        <T k="ext.accessText" n={prompt.entries.length} v={{ site: <b>{prompt.site}</b> }} />
      </p>
      <div className="access-list">
        {prompt.entries.map((e) => (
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
        <button className="button" onClick={() => answer(false)}>
          {t('ext.deny')}
        </button>
        <button className="button primary" autoFocus disabled={!checked.size} onClick={() => answer(true)}>
          {t('ext.allow')}
        </button>
      </div>
    </Dialog>
  )
}

function Confirm(props: { title: string; children: ReactNode; action: string; resolve: (ok: boolean) => void }): ReactNode {
  return (
    <Dialog title={props.title} onClose={() => props.resolve(false)}>
      <p>{props.children}</p>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => props.resolve(false)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus onClick={() => props.resolve(true)}>
          {props.action}
        </button>
      </div>
    </Dialog>
  )
}

function PasskeyRegister({ prompt }: { prompt: Extract<BrowserPrompt, { type: 'passkey-register' }> }): ReactNode {
  // A new entry unless the site's own passkey for this user exists: then replacing it is the likely wish.
  const [choice, setChoice] = useState<string>(() => prompt.entries.find((e) => e.hasPasskey)?.id ?? '')
  return (
    <Dialog title={t('ext.passkeyNewTitle')} onClose={() => prompt.resolve(null)}>
      <p className="passkey-head">
        <Glyph name="passkey" size={22} />
        <span>
          <T k="ext.passkeyNewText" v={{ site: <b>{prompt.site}</b>, user: <b>{prompt.username || t('ext.noName')}</b> }} />
        </span>
      </p>
      {prompt.database && <p className="hint">{t('ext.passkeyDatabase', { database: prompt.database })}</p>}
      {prompt.entries.length > 0 && (
        <>
          <p>{t('ext.passkeyIn')}</p>
          <div className="access-list">
            <label className="checkbox">
              <input type="radio" name="passkey-target" checked={choice === ''} onChange={() => setChoice('')} />
              <span className="access-title">{t('ext.passkeyNewEntry')}</span>
            </label>
            {prompt.entries.map((e) => (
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
        <button className="button" onClick={() => prompt.resolve(null)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus onClick={() => prompt.resolve({ entryId: choice || null })}>
          {t('ext.passkeyCreate')}
        </button>
      </div>
    </Dialog>
  )
}

function PasskeyGet({ prompt }: { prompt: Extract<BrowserPrompt, { type: 'passkey-get' }> }): ReactNode {
  const [choice, setChoice] = useState(prompt.entries[0]?.id ?? '')
  return (
    <Dialog title={t('ext.passkeyUseTitle')} onClose={() => prompt.resolve(null)}>
      <p className="passkey-head">
        <Glyph name="passkey" size={22} />
        <span>
          <T k="ext.passkeyUseText" n={prompt.entries.length} v={{ site: <b>{prompt.site}</b> }} />
        </span>
      </p>
      <div className="access-list">
        {prompt.entries.map((e) => (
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
        <button className="button" onClick={() => prompt.resolve(null)}>
          {t('cancel')}
        </button>
        <button className="button primary" autoFocus disabled={!choice} onClick={() => prompt.resolve(choice)}>
          {t('ext.passkeyUse')}
        </button>
      </div>
    </Dialog>
  )
}

const promptKeys = new WeakMap<BrowserPrompt, number>()
let nextPromptKey = 1
const keyOf = (p: BrowserPrompt): number => {
  if (!promptKeys.has(p)) promptKeys.set(p, nextPromptKey++)
  return promptKeys.get(p)!
}

/** The first question waiting from the browser extension, shown above everything else. */
export function BrowserPrompts(): ReactNode {
  const prompt = useStore((s) => s.browserPrompts[0])
  if (!prompt) return null
  let body: ReactNode
  switch (prompt.type) {
    case 'associate':
      body = <Associate prompt={prompt} />
      break
    case 'access':
      body = <Access prompt={prompt} />
      break
    case 'update-login':
      body = (
        <Confirm title={t('ext.updateTitle')} action={t('ext.update')} resolve={prompt.resolve}>
          {prompt.login === prompt.oldLogin ? (
            <T k="ext.updateText" v={{ title: <b>{prompt.title || t('ext.noTitle')}</b> }} />
          ) : (
            <T
              k="ext.updateBoth"
              v={{ title: <b>{prompt.title || t('ext.noTitle')}</b>, old: <b>{prompt.oldLogin || t('ext.noName')}</b>, new: <b>{prompt.login || t('ext.noName')}</b> }}
            />
          )}
        </Confirm>
      )
      break
    case 'create-group':
      body = (
        <Confirm title={t('ext.groupTitle')} action={t('create')} resolve={prompt.resolve}>
          <T k="ext.groupText" v={{ path: <b>{prompt.path}</b> }} />
        </Confirm>
      )
      break
    case 'passkey-register':
      body = <PasskeyRegister prompt={prompt} />
      break
    case 'passkey-get':
      body = <PasskeyGet prompt={prompt} />
      break
    case 'generate':
      body = <Generator title={t('gen.browserTitle')} onUse={(pw) => prompt.resolve(pw)} onClose={() => prompt.resolve(null)} />
      break
  }
  // Keyed by the prompt, so a new question never inherits the previous one's state.
  return (
    <div className="browser-prompt" key={keyOf(prompt)}>
      {body}
    </div>
  )
}
