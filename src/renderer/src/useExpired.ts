import { useEffect, useState } from 'react'
import { useStore } from './store'
import { useVault } from './vaultLink'

const INTERVAL = 30_000

/** The number of expired entries in the active database. It also changes as time passes. */
export function useExpired(): number {
  const docId = useStore((s) => s.docId)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!docId) return
    const timer = setInterval(() => setTick((n) => n + 1), INTERVAL)
    return () => clearInterval(timer)
  }, [docId])
  return useVault<number>(docId ? { action: 'expired', doc: docId } : null, tick) ?? 0
}
