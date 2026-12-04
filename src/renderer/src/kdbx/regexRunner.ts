import type { RegexTest } from './windowMatch'

/** How long one regular expression may run on a title. */
export const REGEX_TIME_LIMIT = 100

let worker: Worker | null = null
let next = 1
/** One expression at a time: a stopped worker takes only its own with it. */
let queue: Promise<unknown> = Promise.resolve()

function run(source: string, title: string): Promise<boolean | null> {
  const w = (worker ??= new Worker(new URL('./regexWorker.ts', import.meta.url), { type: 'module' }))
  const id = next++
  return new Promise((resolve) => {
    const done = (found: boolean | null): void => {
      clearTimeout(timer)
      w.removeEventListener('message', heard)
      resolve(found)
    }
    const heard = (e: MessageEvent<{ id: number; found: boolean | null }>): void => {
      if (e.data?.id === id) done(e.data.found === true ? true : e.data.found === false ? false : null)
    }
    // Too long: the worker is ended, and the next expression gets a new one.
    const timer = setTimeout(() => {
      w.terminate()
      if (worker === w) worker = null
      done(null)
    }, REGEX_TIME_LIMIT)
    w.addEventListener('message', heard)
    w.postMessage({ id, source, title })
  })
}

/** Regular expressions of window associations, each with a time limit. */
export const workerRegexTest: RegexTest = (source, title) => {
  const result = queue.then(() => run(source, title))
  queue = result.catch(() => null)
  return result.catch(() => null)
}
