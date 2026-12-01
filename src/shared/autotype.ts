/** What auto-type sends, once every field has been read. */

export const TYPED_KEYS = ['tab', 'enter', 'space', 'up', 'down', 'left', 'right', 'backspace'] as const
export type TypedKey = (typeof TYPED_KEYS)[number]
export type TypeStep = { text: string } | { key: TypedKey } | { delay: number }

/**
 * - `untrusted`: macOS has not given KeeStore the permission
 * - `no-app`: no other application came to the front
 * - `modifiers`: a modifier key stayed down
 * - `pressed`: a modifier key was pressed while typing, where that changes what is typed
 * - `blocked`: the application in front has more rights than KeeStore (Windows)
 * - `wayland`: Wayland doesn't let an application type into others
 * - `characters`: the keyboard has no room for all the characters (X11)
 * - `library`: the library that types is missing or damaged
 * - `stopped`: another application (or window, except on macOS) came to the front while typing
 */
export type TypeResult = 'done' | 'busy' | 'untrusted' | 'no-app' | 'modifiers' | 'pressed' | 'blocked' | 'wayland' | 'characters' | 'library' | 'stopped' | 'failed'

export const MAX_TEXT = 20_000
export const MAX_STEPS = 2_000
export const MAX_DELAY = 60_000

/** Characters that are keys or commands rather than text: a line break would press Enter. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

/** Whether the steps of a sequence stay within the limits. */
export function withinLimits(steps: TypeStep[]): boolean {
  let text = 0
  let delay = 0
  for (const s of steps) {
    if ('text' in s) text += s.text.length
    else if ('delay' in s) delay += s.delay
  }
  return steps.length <= MAX_STEPS && text <= MAX_TEXT && delay <= MAX_DELAY
}

/** Steps as the window sent them, or null if they are not what it may send. */
export function sanitizeSteps(value: unknown): TypeStep[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_STEPS) return null
  const steps: TypeStep[] = []
  for (const v of value) {
    if (!v || typeof v !== 'object') return null
    if (typeof v.text === 'string' && !CONTROL.test(v.text)) steps.push({ text: v.text })
    else if (TYPED_KEYS.includes(v.key)) steps.push({ key: v.key })
    else if (Number.isInteger(v.delay) && v.delay >= 0) steps.push({ delay: v.delay })
    else return null
  }
  return withinLimits(steps) ? steps : null
}
