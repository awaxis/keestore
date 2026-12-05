import { describe, expect, it } from 'vitest'
import { saveButtonState } from '../src/renderer/src/unsaved'

const base = { view: 'main' as const, dirty: false, saveError: null, filePath: '/tmp/a.kdbx', draft: false, draftChanged: false, writing: false }

describe('the Save button with auto-save (CR-041)', () => {
  it('is as before without auto-save', () => {
    expect(saveButtonState({ ...base, dirty: true }, 'off')).toBe('plain')
    expect(saveButtonState({ ...base, saveError: 'denied' }, 'off')).toBe('plain')
  })

  it('says Saved when nothing is left to save', () => {
    expect(saveButtonState(base, 'change')).toBe('saved')
    // A draft open with no change yet holds nothing back.
    expect(saveButtonState({ ...base, draft: true }, 'change')).toBe('saved')
  })

  it('says Saving… while a change waits for its delay, and while it is written', () => {
    expect(saveButtonState({ ...base, dirty: true }, 'change')).toBe('saving')
    expect(saveButtonState({ ...base, writing: true }, 'change')).toBe('saving')
    expect(saveButtonState({ ...base, dirty: true, draft: true, writing: true }, 'change')).toBe('saving')
  })

  it('says Save while an edit in progress holds the save', () => {
    expect(saveButtonState({ ...base, draft: true, draftChanged: true }, 'change')).toBe('waiting')
    expect(saveButtonState({ ...base, draft: true, dirty: true }, 'change')).toBe('waiting')
  })

  it('says Not Saved after a failure, until a save succeeds', () => {
    expect(saveButtonState({ ...base, dirty: true, saveError: 'read-only' }, 'change')).toBe('failed')
    expect(saveButtonState({ ...base, draft: true, draftChanged: true, saveError: 'read-only' }, 'change')).toBe('failed')
  })

  it('is as before for a database never saved, which needs Save As', () => {
    expect(saveButtonState({ ...base, filePath: null, dirty: true }, 'change')).toBe('plain')
  })

  it('is as before outside an unlocked database', () => {
    expect(saveButtonState({ ...base, view: 'unlock' }, 'change')).toBe('plain')
    expect(saveButtonState({ ...base, view: 'welcome' }, 'change')).toBe('plain')
  })
})
