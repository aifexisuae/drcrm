'use client'
import { useEffect } from 'react'
import { ping } from '@/app/o/[slug]/presence-actions'
import { HEARTBEAT_MS } from '@/lib/presence'

/** Tells the server this person is active, now and every two minutes while the tab is visible. Renders nothing. */
export function Heartbeat({ slug }: { slug: string }) {
  useEffect(() => {
    const beat = () => { if (document.visibilityState === 'visible') ping(slug).catch(() => {}) }
    beat()
    const t = setInterval(beat, HEARTBEAT_MS)
    document.addEventListener('visibilitychange', beat)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', beat) }
  }, [slug])
  return null
}
