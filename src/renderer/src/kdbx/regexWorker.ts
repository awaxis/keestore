/** Runs the regular expressions of window associations apart (CR-030): one that never ends is stopped from outside. */
/** The DOM types know the window's postMessage, not a worker's. */
const scope = self as unknown as Worker
scope.onmessage = (e: MessageEvent<{ id: number; source: string; title: string }>): void => {
  const { id, source, title } = e.data
  let found: boolean | null
  try {
    found = new RegExp(source, 'i').test(title)
  } catch {
    found = null
  }
  scope.postMessage({ id, found })
}

export {}
