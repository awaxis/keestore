import { useState, type FormEvent, type ReactNode } from 'react'
import * as B from '../kdbx/browser'
import { useStore, type BrowserPrompt } from '../store'
import { Dialog, Generator } from './Modals'

function Associate({ resolve }: { resolve: (name: string | null) => void }): ReactNode {
  const db = useStore((s) => s.db)
  const [name, setName] = useState('')
  const taken = !!db && B.browserConnections(db).some((c) => c.id === name.trim())
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (name.trim()) resolve(name.trim())
  }
  return (
    <Dialog title="Connect a Browser?" onClose={() => resolve(null)}>
      <p>
        The KeePassXC-Browser extension wants to connect to <b>{db?.meta.name || 'this database'}</b>. Once connected, it can ask for logins; you
        approve each site the first time.
      </p>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <div className="field-label">Name this connection</div>
          <input autoFocus value={name} placeholder="For example: Firefox on my laptop" onChange={(e) => setName(e.target.value)} />
        </label>
        {taken && <p className="hint">A connection with this name exists. It will be replaced.</p>}
        <div className="modal-buttons">
          <span className="spacer" />
          <button type="button" className="button" onClick={() => resolve(null)}>
            Deny
          </button>
          <button type="submit" className="button primary" disabled={!name.trim()}>
            Connect
          </button>
        </div>
      </form>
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
    <Dialog title="Allow Access to Logins?" onClose={() => prompt.resolve(null)}>
      <p>
        <b>{prompt.site}</b> is asking for {prompt.entries.length === 1 ? 'this login' : 'these logins'}:
      </p>
      <div className="access-list">
        {prompt.entries.map((e) => (
          <label key={e.id} className="checkbox">
            <input type="checkbox" checked={checked.has(e.id)} onChange={(ev) => toggle(e.id, ev.target.checked)} />
            <span className="access-title">{e.title || '(no title)'}</span>
            {e.username && <span className="access-user">{e.username}</span>}
            {e.database && <span className="access-user">· {e.database}</span>}
          </label>
        ))}
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember this decision on this computer
      </label>
      <div className="modal-buttons">
        <span className="spacer" />
        <button className="button" onClick={() => answer(false)}>
          Deny
        </button>
        <button className="button primary" autoFocus disabled={!checked.size} onClick={() => answer(true)}>
          Allow Selected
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
          Cancel
        </button>
        <button className="button primary" autoFocus onClick={() => props.resolve(true)}>
          {props.action}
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
      body = <Associate resolve={prompt.resolve} />
      break
    case 'access':
      body = <Access prompt={prompt} />
      break
    case 'update-login':
      body = (
        <Confirm title="Update Login?" action="Update" resolve={prompt.resolve}>
          The browser wants to save a new password for <b>{prompt.title || '(no title)'}</b>
          {prompt.login !== prompt.oldLogin ? (
            <>
              {' '}
              and change its username from <b>{prompt.oldLogin || '(none)'}</b> to <b>{prompt.login || '(none)'}</b>
            </>
          ) : null}
          . The current version stays in the entry’s history.
        </Confirm>
      )
      break
    case 'create-group':
      body = (
        <Confirm title="Create Group?" action="Create" resolve={prompt.resolve}>
          The browser wants to create the group <b>{prompt.path}</b> for new logins.
        </Confirm>
      )
      break
    case 'generate':
      body = <Generator title="Generate a Password for the Browser" onUse={(pw) => prompt.resolve(pw)} onClose={() => prompt.resolve(null)} />
      break
  }
  // Keyed by the prompt, so a new question never inherits the previous one's state.
  return (
    <div className="browser-prompt" key={keyOf(prompt)}>
      {body}
    </div>
  )
}
