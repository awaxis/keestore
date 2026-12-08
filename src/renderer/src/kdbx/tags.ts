/** Tags as the Tags field edits them (CR-028): chips, and a text being typed. Compared without case, as in the sidebar. */

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** The tags in a text: separated by commas, trimmed, empty ones and repeats left out. */
export function parseTags(text: string): string[] {
  const tags: string[] = []
  for (const raw of text.split(',')) {
    const tag = raw.trim()
    if (tag && !tags.some((t) => same(t, tag))) tags.push(tag)
  }
  return tags
}

/** A typed tag takes the spelling the database already has, so one tag isn't split by case. */
export const spelled = (known: string[], tag: string): string => known.find((k) => same(k, tag)) ?? tag

/**
 * Puts `added` among the chips at `at`, leaving out those the chips already have.
 * Returns the chips and where the next ones go.
 */
export function insertTags(chips: string[], at: number, added: string[]): { chips: string[]; at: number } {
  const fresh: string[] = []
  for (const tag of added) if (!chips.some((c) => same(c, tag)) && !fresh.some((f) => same(f, tag))) fresh.push(tag)
  const i = Math.max(0, Math.min(at, chips.length))
  return { chips: [...chips.slice(0, i), ...fresh, ...chips.slice(i)], at: i + fresh.length }
}

/**
 * An entry's tags with `add` added (unless it has them, whatever their case) and `remove` taken out (whatever their case).
 * Null when nothing changes (CR-053).
 */
export function changedTags(tags: string[], add: string[], remove: string[]): string[] | null {
  const kept = tags.filter((t) => !remove.some((r) => same(r, t)))
  const next = insertTags(kept, kept.length, add).chips
  return next.length === tags.length && next.every((t, i) => t === tags[i]) ? null : next
}

/** Whether the tags hold `tag`, whatever its case. */
export const hasTag = (tags: string[], tag: string): boolean => tags.some((t) => same(t, tag))

/** The draft's tags: the chips, with what is being typed at its place. */
export const draftTags = (chips: string[], at: number, text: string, known: string[]): string[] =>
  insertTags(
    chips,
    at,
    parseTags(text).map((t) => spelled(known, t))
  ).chips

/** The list under the field: tags of the database the chips don't have, containing the text, those starting with it first. */
export function suggestTags(known: string[], chips: string[], text: string, max = 50): string[] {
  const q = text.trim().toLowerCase()
  const free = known.filter((k) => !chips.some((c) => same(c, k)) && k.toLowerCase().includes(q))
  const starts = free.filter((k) => k.toLowerCase().startsWith(q))
  return [...starts, ...free.filter((k) => !k.toLowerCase().startsWith(q))].slice(0, max)
}
