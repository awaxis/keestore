import { useEffect, useMemo, useState } from 'react'
import * as Q from './kdbx/search'
import { useStore } from './store'

const INTERVAL = 30_000

/** The number of expired entries. It also changes as time passes. */
export function useExpired(): number {
  const db = useStore((s) => s.db)
  const rev = useStore((s) => s.rev)
  const [seen, setSeen] = useState(0)
  useEffect(() => {
    if (!db) return
    const timer = setInterval(() => setSeen(Q.expiredCount(db)), INTERVAL)
    return () => clearInterval(timer)
  }, [db])
  return useMemo(() => (db ? Q.expiredCount(db) : 0), [db, rev, seen])
}
