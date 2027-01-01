/**
 * Stands for a database file in what the window keeps about it. Not an ID of the database: copies of a file share it.
 * Not its path either: clearing the recent files must leave none behind.
 */
export function fileMark(path: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let i = 0; i < path.length; i++) {
    a = Math.imul(a ^ path.charCodeAt(i), 2654435761)
    b = Math.imul(b ^ path.charCodeAt(i), 1597334677)
  }
  const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, '0')
  // The letter keeps the keys in the order they were added: those that look like numbers come first.
  return `f${hex(a)}${hex(b)}`
}
