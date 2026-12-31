import { describe, expect, it } from 'vitest'
import { DEFAULT_PRESET_ID, defaultGeneratorPreset, GENERATOR_MAX_PRESETS, sanitizePresets, type GeneratorPreset } from '../src/shared/api'
import { missingPresets, suggestedPresets, withSuggested } from '../src/shared/suggestedPresets'
import { generatePassword } from '../src/renderer/src/kdbx/database'

const own = (patch: Partial<GeneratorPreset>): GeneratorPreset => ({ ...defaultGeneratorPreset, id: 'own', name: 'Own', length: 12, ...patch })
const names = (list: GeneratorPreset[]): string[] => list.map((p) => p.name)
const all = ['Only letters', 'Medium', 'Long', 'Hard', '4-digit PIN', '128-bit hash', '256-bit hash', 'Passphrase']

describe('suggested generator presets (CR-090)', () => {
  it('come after Default and the presets already there', () => {
    expect(names(withSuggested([defaultGeneratorPreset, own({})]))).toEqual(['Default', 'Own', ...all])
    expect(missingPresets(withSuggested([defaultGeneratorPreset]))).toEqual([])
  })

  it('are valid, each different from the others and from Default', () => {
    const list = [defaultGeneratorPreset, ...suggestedPresets()]
    expect(sanitizePresets(list)).toEqual(list)
    expect(new Set(list.map(({ id, name, ...settings }) => JSON.stringify(settings))).size).toBe(list.length)
  })

  it('make the passwords they promise', () => {
    const make = (name: string): string => generatePassword(suggestedPresets().find((p) => p.name === name)!)
    expect(make('4-digit PIN')).toMatch(/^\d{4}$/)
    expect(make('128-bit hash')).toMatch(/^[0-9a-f]{32}$/)
    expect(make('256-bit hash')).toMatch(/^[0-9a-f]{64}$/)
    expect(make('Only letters')).toMatch(/^[A-Za-z]{16}$/)
    expect(make('Long')).toMatch(/^[A-Za-z0-9]{32}$/)
    expect(make('Hard')).toHaveLength(32)
  })

  it('are not missing when renamed, adjusted, or made by hand with the same settings', () => {
    const [letters, medium, long] = suggestedPresets()
    const list = [defaultGeneratorPreset, { ...letters, name: 'Mine' }, { ...medium, length: 18 }, { ...long, id: 'own', name: 'Thirty-two' }]
    expect(names(missingPresets(list))).toEqual(['Hard', '4-digit PIN', '128-bit hash', '256-bit hash', 'Passphrase'])
  })

  it('the passphrase is known by what it makes, not by the options of the other modes', () => {
    const phrase = suggestedPresets().at(-1)!
    const others = withSuggested([defaultGeneratorPreset]).filter((p) => p.id !== phrase.id)
    expect(names(missingPresets([...others, { ...phrase, id: 'own', length: 9, pattern: { text: 'd', shuffle: false } }]))).toEqual([])
    expect(names(missingPresets([...others, { ...phrase, id: 'own', passphrase: { ...phrase.passphrase!, words: 5 } }]))).toEqual(['Passphrase 2'])
    // Default's own characters, once it makes a passphrase, aren't a password preset any more.
    expect(names(missingPresets([{ ...defaultGeneratorPreset, mode: 'passphrase' }]))).not.toContain('Passphrase')
  })

  it('are missing again once removed', () => {
    const list = withSuggested([defaultGeneratorPreset]).filter((p) => p.name !== 'Hard')
    expect(names(missingPresets(list))).toEqual(['Hard'])
  })

  it('take another name when theirs is used by a different preset', () => {
    expect(names(missingPresets([defaultGeneratorPreset, own({ name: 'Long' })]))).toContain('Long 2')
  })

  it('stop at what a list can hold', () => {
    const full = [defaultGeneratorPreset, ...Array.from({ length: GENERATOR_MAX_PRESETS - 3 }, (_, i) => own({ id: `p${i}` }))]
    expect(missingPresets(full)).toHaveLength(2)
    expect(sanitizePresets(withSuggested(full))).toHaveLength(GENERATOR_MAX_PRESETS)
    expect(missingPresets(withSuggested(full))).toEqual([])
    expect(full[0].id).toBe(DEFAULT_PRESET_ID)
  })
})
