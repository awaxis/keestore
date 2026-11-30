import { Fragment, type ReactNode } from 'react'
import { template, type TextKey, type ValueNames } from '@shared/i18n'

/** Like `t`, with elements as values: <T k="ext.groupText" v={{ path: <b>…</b> }} />. `n` chooses the plural. */
export function T<K extends TextKey>({ k, v, n }: { k: K; v: Record<ValueNames<K>, ReactNode>; n?: number }): ReactNode {
  const values = v as Record<string, ReactNode>
  // Odd parts are placeholder names.
  return template(k, n)
    .split(/\{(\w+)\}/)
    .map((part, i) => <Fragment key={i}>{i % 2 ? values[part] : part}</Fragment>)
}
