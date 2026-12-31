import { CONTROL, withinLimits, type TypedKey, type TypeStep } from '../../../shared/autotype'
import { t } from '../../../shared/i18n'
import * as K from './database'
import { hasReference, type FieldRefs } from './fieldRefs'
import { totpCode } from './totp'

/** Auto-type sequences, as KeePass writes them. Only what can be typed safely is accepted. */

export const DEFAULT_SEQUENCE = '{USERNAME}{TAB}{PASSWORD}{ENTER}'

export function autoTypeEnabled(entry: K.Entry): boolean {
  if (!entry.autoType.enabled) return false
  for (let g = entry.parentGroup; g; g = g.parentGroup) if (typeof g.enableAutoType === 'boolean') return g.enableAutoType
  return true
}

/** The sequence an entry gets from its groups when it has none of its own. */
export function inheritedSequence(entry: K.Entry): string {
  for (let g = entry.parentGroup; g; g = g.parentGroup) if (g.defaultAutoTypeSeq) return g.defaultAutoTypeSeq
  return DEFAULT_SEQUENCE
}

export const sequenceOf = (entry: K.Entry): string => entry.autoType.defaultSequence || inheritedSequence(entry)

type Token = { text: string } | { key: TypedKey; times: number } | { delay: number } | { field: string } | { custom: string } | { totp: true }

const KEYS: Record<string, TypedKey> = {
  TAB: 'tab',
  ENTER: 'enter',
  SPACE: 'space',
  UP: 'up',
  DOWN: 'down',
  LEFT: 'left',
  RIGHT: 'right',
  BACKSPACE: 'backspace',
  BS: 'backspace',
  BKSP: 'backspace'
}
const FIELDS: Record<string, string> = { TITLE: 'Title', USERNAME: 'UserName', PASSWORD: 'Password', URL: 'URL' }
const MAX_TIMES = 100

/** Throws with the part that cannot be typed. */
export function parseSequence(sequence: string): Token[] {
  const tokens: Token[] = []
  const text = (c: string): void => {
    const last = tokens.at(-1)
    if (last && 'text' in last) last.text += c
    else tokens.push({ text: c })
  }
  const refuse = (part: string): never => {
    throw new Error(t('autotype.unknown', { part }))
  }
  for (let i = 0; i < sequence.length; ) {
    const c = sequence[i]
    if (c === '~') tokens.push({ key: 'enter', times: 1 })
    else if ('+^%()}'.includes(c)) refuse(c)
    else if (c !== '{') {
      if (CONTROL.test(c)) throw new Error(t('autotype.lineBreak'))
      text(c)
    } else {
      const escaped = /^\{([+^%~(){}])\}/.exec(sequence.slice(i, i + 3))
      if (escaped) {
        text(escaped[1])
        i += 3
        continue
      }
      const end = sequence.indexOf('}', i)
      if (end < 0) refuse(sequence.slice(i))
      const body = sequence.slice(i + 1, end)
      const [, word, count] = /^([A-Za-z]+)(?: +(\d{1,9}))?$/.exec(body) ?? []
      const name = word?.toUpperCase() ?? ''
      const custom = /^S:(.+)$/i.exec(body)
      if (custom) tokens.push({ custom: custom[1] })
      else if (Object.hasOwn(KEYS, name)) {
        const times = count === undefined ? 1 : Number(count)
        if (times > MAX_TIMES) refuse(`{${body}}`)
        tokens.push({ key: KEYS[name], times })
      } else if (name === 'DELAY' && count !== undefined) tokens.push({ delay: Number(count) })
      else if (count !== undefined) refuse(`{${body}}`)
      else if (name === 'TOTP') tokens.push({ totp: true })
      else if (Object.hasOwn(FIELDS, name)) tokens.push({ field: FIELDS[name] })
      else refuse(`{${body}}`)
      i = end
    }
    i++
  }
  return tokens
}

function typed(value: string, name: string): TypeStep {
  if (hasReference(value)) throw new Error(t('autotype.reference', { name }))
  if (CONTROL.test(value)) throw new Error(t('autotype.fieldLines', { name }))
  return { text: value }
}

/** Everything to type for an entry, read before the first key is sent. What a field holds is never read as a sequence. */
export async function autoTypeSteps(entry: K.Entry, sequence = sequenceOf(entry), refs?: FieldRefs): Promise<TypeStep[]> {
  const steps: TypeStep[] = []
  const read = (field: string): string => refs?.text(entry, field) ?? K.fieldText(entry, field)
  for (const token of parseSequence(sequence)) {
    if ('text' in token || 'delay' in token) steps.push(token)
    else if ('key' in token) for (let n = 0; n < token.times; n++) steps.push({ key: token.key })
    else if ('field' in token) steps.push(typed(read(token.field), `{${token.field.toUpperCase()}}`))
    else if ('custom' in token) {
      const fields = K.customFields(entry)
      const wanted = token.custom.toLowerCase()
      const field = fields.find((f) => f.key === token.custom) ?? fields.find((f) => f.key.toLowerCase() === wanted)
      if (!field) throw new Error(t('autotype.noField', { name: token.custom }))
      steps.push(typed(read(field.key), `{S:${token.custom}}`))
    } else {
      const totp = refs ? refs.totp(entry) : K.entryTotp(entry)
      if (!totp) throw new Error(t('autotype.noTotp'))
      steps.push({ text: await totpCode(totp) })
    }
  }
  const kept = steps.filter((s) => !('text' in s) || s.text)
  if (!withinLimits(kept)) throw new Error(t('autotype.tooLong'))
  if (!kept.some((s) => !('delay' in s))) throw new Error(t('autotype.nothing'))
  return kept
}
