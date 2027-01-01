import { expect, it } from 'vitest'
import { fileMark } from '../src/renderer/src/fileMark'

it('tells files apart without naming them', () => {
  const paths = Array.from({ length: 5000 }, (_, i) => `/home/sam/${i % 2 ? 'copy/' : ''}vault ${i}.kdbx`)
  const marks = paths.map(fileMark)
  expect(new Set(marks).size).toBe(5000)
  expect(marks.every((m) => /^f[0-9a-f]{16}$/.test(m))).toBe(true)
  expect(fileMark(paths[7])).toBe(marks[7])
})
