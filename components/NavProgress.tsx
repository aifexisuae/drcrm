'use client'
import { useEffect, useRef, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

/** A thin bar across the top that starts the moment an in-app link is clicked and finishes when the new page is in. */
export function NavProgress() {
  const path = usePathname(); const sp = useSearchParams()
  const [on, setOn] = useState(false)
  const t = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a')
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return
      const u = new URL(a.href, location.href)
      if (u.origin !== location.origin || (u.pathname === location.pathname && u.search === location.search)) return
      setOn(true)
      if (t.current) clearTimeout(t.current)
      t.current = setTimeout(() => setOn(false), 20000)   // safety: never leave the bar running
    }
    document.addEventListener('click', click, true)
    return () => document.removeEventListener('click', click, true)
  }, [])
  useEffect(() => { setOn(false); if (t.current) clearTimeout(t.current) }, [path, sp])
  return on ? <div className="navbar" role="progressbar" aria-label="Loading page" /> : null
}
