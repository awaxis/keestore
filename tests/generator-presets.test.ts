import { describe, expect, it } from 'vitest'
import * as K from '../src/renderer/src/kdbx/database'
import { DEFAULT_PRESET_ID, defaultGeneratorPreset, type GeneratorPreset } from '../src/shared/api'
import { PRESETS_KEY, parsePresets, readPresets, writePresets, type PresetList } from '../src/renderer/src/kdbx/generatorPresets'

const kdf = { memoryMiB: 1, iterations: 2, parallelism: 1 }
const create = (): K.Kdbx => K.createDatabase('T', 'pw', null, kdf)
const preset = (id: string, patch: Partial<GeneratorPreset> = {}): GeneratorPreset => ({ ...defaultGeneratorPreset, id, name: id, ...patch })
const names = (db: K.Kdbx): string[] => readPresets(db)!.presets.map((p) => p.name)

/** Two computers with the same file, holding presets a and b. */
async function pair(list: PresetList = { start: DEFAULT_PRESET_ID, presets: [defaultGeneratorPreset, preset('a'), preset('b')] }): Promise<[K.Kdbx, K.Kdbx]> {
  const db = create()
  writePresets(db, list)
  const file = await K.saveDatabase(db)
  return [await K.openDatabase(file, 'pw'), await K.openDatabase(file, 'pw')]
}

describe('generator presets in the database (CR-026)', () => {
  it('a new database has none, and opening one adds none', async () => {
    const db = create()
    expect(readPresets(db)).toBeNull()
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    expect(readPresets(back)).toBeNull()
    expect(back.meta.customData.has(PRESETS_KEY)).toBe(false)
  })

  it('keeps them in the file, with the preset selected on opening', async () => {
    const db = create()
    writePresets(db, { start: 'long', presets: [defaultGeneratorPreset, preset('long', { length: 40, symbols: false })] })
    const back = await K.openDatabase(await K.saveDatabase(db), 'pw')
    expect(readPresets(back)).toEqual({ start: 'long', presets: [defaultGeneratorPreset, preset('long', { length: 40, symbols: false })] })
  })

  it('applies the checks of the settings', () => {
    const list = parsePresets(JSON.stringify({ start: 'gone', presets: [preset('x', { length: 999 }), preset('x'), { name: 'no id' }] }))!
    expect(list.presets.map((p) => p.id)).toEqual([DEFAULT_PRESET_ID, 'x'])
    expect(list.presets[1].length).toBe(64)
    expect(list.start).toBe(DEFAULT_PRESET_ID)
    for (const bad of [undefined, '', 'nope', '{}', '{"presets":3}']) expect(parsePresets(bad), String(bad)).toBeNull()
  })

  it('merges preset by preset: changes, additions and removals of both sides', async () => {
    const [here, there] = await pair()
    const h = readPresets(here)!
    writePresets(here, { ...h, presets: [...h.presets.filter((p) => p.id !== 'a'), preset('mine')] })
    const t = readPresets(there)!
    writePresets(there, { ...t, presets: [...t.presets.map((p) => (p.id === 'b' ? { ...p, length: 32 } : p)), preset('theirs')] })
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(names(here)).toEqual(['Default', 'b', 'mine', 'theirs'])
    expect(readPresets(here)!.presets.find((p) => p.id === 'b')!.length).toBe(32)
  })

  it('keeps the local preset when both sides changed it', async () => {
    const [here, there] = await pair()
    const edit = (db: K.Kdbx, length: number): void => {
      const l = readPresets(db)!
      writePresets(db, { ...l, presets: l.presets.map((p) => (p.id === 'a' ? { ...p, length } : p)) })
    }
    edit(here, 10)
    edit(there, 50)
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(readPresets(here)!.presets.find((p) => p.id === 'a')!.length).toBe(10)
  })

  it('takes the start preset changed on the other side, and drops one removed there', async () => {
    let [here, there] = await pair()
    writePresets(there, { ...readPresets(there)!, start: 'b' })
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(readPresets(here)!.start).toBe('b')
    ;[here, there] = await pair({ start: 'a', presets: [defaultGeneratorPreset, preset('a')] })
    writePresets(there, { start: DEFAULT_PRESET_ID, presets: [defaultGeneratorPreset] })
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(readPresets(here)).toEqual({ start: DEFAULT_PRESET_ID, presets: [defaultGeneratorPreset] })
  })

  it('takes the presets of a file when this side has none', async () => {
    const db = create()
    const file = await K.saveDatabase(db)
    const here = await K.openDatabase(file, 'pw')
    const there = await K.openDatabase(file, 'pw')
    writePresets(there, { start: DEFAULT_PRESET_ID, presets: [defaultGeneratorPreset, preset('shared')] })
    await K.mergeFromDisk(here, await K.saveDatabase(there))
    expect(names(here)).toEqual(['Default', 'shared'])
  })

  it('a merge that changes nothing leaves the database as the file is', async () => {
    const [here] = await pair()
    const file = await K.saveDatabase(here)
    K.markSaved(here)
    const other = await K.openDatabase(file, 'pw')
    expect(await K.mergeFromDisk(here, await K.saveDatabase(other))).toBe(false)
  })
})
