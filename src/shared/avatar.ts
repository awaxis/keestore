/** The account's avatar (CR-092), as the website draws it: initials on a colour of the address. No picture is fetched. */

/** Initials: from the name's first and last words, else from the address's first two parts. */
export function initialsOf(name: string | null | undefined, email: string): string {
  const words = (name ?? '').split(/\s+/).filter(Boolean)
  const parts = words.length ? [words[0], words.length > 1 ? words[words.length - 1] : ''] : email.split('@')[0].split(/[._+-]+/).filter(Boolean).slice(0, 2)
  return parts.map((w) => [...w][0] ?? '').join('').toLocaleUpperCase() || '?'
}

/** A colour of its own for each address: the same one everywhere. */
export function avatarHue(email: string): number {
  let h = 0
  for (const c of email) h = (h * 31 + c.codePointAt(0)!) % 360
  return h
}
