/** What Choose Icon remembers on this computer (CR-093): the set shown and the sections folded. */
export type IconSection = 'standard' | 'sets' | 'database'

/** Not an ID a set can have. */
export const SUGGESTED_SET = ':suggested'

const KEY = 'keestore.iconPicker'

export interface IconPickerState {
  set: string
  folded: IconSection[]
}

export function iconPickerState(): IconPickerState {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<IconPickerState>
    return { set: typeof v.set === 'string' ? v.set : SUGGESTED_SET, folded: Array.isArray(v.folded) ? v.folded : [] }
  } catch {
    return { set: SUGGESTED_SET, folded: [] }
  }
}

export const keepIconPickerState = (state: IconPickerState): void => localStorage.setItem(KEY, JSON.stringify(state))

/** Shows a set next time; `instead`: only if this one was shown. */
export function showIconSet(set: string, instead?: string): void {
  const state = iconPickerState()
  if (instead === undefined || state.set === instead) keepIconPickerState({ ...state, set })
}
