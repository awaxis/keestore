import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import * as U from '../src/renderer/src/undo'

const file = (name: string, text = name): K.FileData => ({ name, data: new TextEncoder().encode(text).buffer as ArrayBuffer })
const names = (list: K.FileData[]): string[] => list.map((f) => f.name)

describe('files dropped on an entry (CR-051)', () => {
  it('numbers a name already used, as Add does', () => {
    const list = K.withAttachments([file('key.pem')], [file('key.pem'), file('key.pem'), file('cert.crt')])
    expect(names(list)).toEqual(['key.pem', 'key.pem (2)', 'key.pem (3)', 'cert.crt'])
  })

  it('attaches as an edit: a version goes into the history, and undo takes the files away', async () => {
    const db = K.createDatabase('T', 'pw', null, { memoryMiB: 1, iterations: 2, parallelism: 1 })
    const entry = K.addEntry(db, db.getDefaultGroup())
    entry.fields.set('Title', 'Server')
    const before = K.entrySnapshot(entry)
    const d = K.entryDraft(entry)
    await K.applyEntryDraft(db, entry, { ...d, attachments: K.withAttachments(d.attachments, [file('id_ed25519', 'secret')]) })
    U.record('drop', U.entryEdited(db, 'Attach Files', entry, before))
    expect(names(K.entryDraft(entry).attachments)).toEqual(['id_ed25519'])
    expect(entry.history.length).toBe(1)
    U.undoStep('drop')
    expect(K.entryDraft(entry).attachments).toEqual([])
    expect(entry.history.length).toBe(2)
    U.forget('drop')
  })
})
