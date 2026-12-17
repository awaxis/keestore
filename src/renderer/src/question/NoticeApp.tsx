/**
 * KeeStore's own notifications (CR-069), in the upper right corner: given already worded by the main process,
 * they close by themselves, or when clicked.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import appIcon from '../assets/icon.png'

const api = window.keestoreQuestion

type Notice = { id: number; title: string; body: string }
type Shown = Notice & { leaving?: boolean }

/** As the .notice-out animation. */
const LEAVE_MS = 180

export function NoticeApp(): ReactNode {
  const [notices, setNotices] = useState<Shown[]>([])
  const root = useRef<HTMLDivElement>(null)
  // A notice gone from the list leaves as it came, then is dropped.
  useEffect(
    () =>
      api.onNotices((next) => {
        const ids = new Set(next.map((n) => n.id))
        setNotices((shown) => {
          const leaving = shown.filter((n) => !ids.has(n.id)).map((n) => ({ ...n, leaving: true }))
          const merged = [...next, ...leaving].sort((a, b) => a.id - b.id)
          if (leaving.length) setTimeout(() => setNotices((now) => now.filter((n) => !leaving.some((l) => l.id === n.id))), LEAVE_MS)
          return merged
        })
      }),
    []
  )
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const observer = new ResizeObserver(() => api.noticeResize(el.getBoundingClientRect().height))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="notice-list" ref={root}>
      {notices.map((n) => (
        <div key={n.id} className={n.leaving ? 'notice leaving' : 'notice'} role="status" onClick={() => api.dismissNotice(n.id)}>
          <img className="notice-icon" src={appIcon} alt="" draggable={false} />
          <div className="notice-text">
            <div className="notice-title">{n.title}</div>
            <div className="notice-body">{n.body}</div>
          </div>
        </div>
      ))}
    </div>
  )
}
