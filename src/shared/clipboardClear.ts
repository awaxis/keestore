/** When the copied secret will be cleared. Times in ms. */
export interface ClipboardClear {
  until: number
  total: number
}

/** Whole seconds left, within the delay even if the computer's clock was changed. */
export function secondsLeft({ until, total }: ClipboardClear, now: number): number {
  return Math.ceil(Math.max(0, Math.min(total, until - now)) / 1000)
}

/** Delay until the number of seconds left changes. */
export function nextTick({ until }: ClipboardClear, now: number): number {
  const left = until - now
  return left > 0 ? left % 1000 || 1000 : 1000
}
