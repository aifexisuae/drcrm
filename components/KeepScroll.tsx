'use client'
import { useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

const KEY = 'keep-scroll'
const scrollers = (el: Element | null) => {
  const out: Element[] = []
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    const o = getComputedStyle(n).overflowY
    if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) out.push(n)
  }
  return out
}
const id = (n: Element) => n.tagName + '.' + String((n as HTMLElement).className)

/** Forms marked data-keep-scroll return to the same place on the page after they answer (the page reloads with a message; without this it would jump to the top). */
export function KeepScroll() {
  const path = usePathname(); const sp = useSearchParams().toString()
  useEffect(() => {
    const onSubmit = (e: Event) => {
      const f = (e.target as Element | null)?.closest?.('[data-keep-scroll]')
      if (!f) return
      try { sessionStorage.setItem(KEY, JSON.stringify({ y: window.scrollY, els: scrollers(f).map(n => [id(n), n.scrollTop]) })) } catch { /* private mode: ignore */ }
    }
    document.addEventListener('submit', onSubmit, true)
    return () => document.removeEventListener('submit', onSubmit, true)
  }, [])
  useEffect(() => {
    let saved: { y: number; els: [string, number][] } | null = null
    try { const r = sessionStorage.getItem(KEY); if (r) { saved = JSON.parse(r); sessionStorage.removeItem(KEY) } } catch { /* ignore */ }
    if (!saved) return
    const s = saved
    const apply = () => {
      window.scrollTo(0, s.y)
      for (const [k, top] of s.els) document.querySelectorAll('*').forEach(n => { if (id(n) === k && n.scrollHeight > n.clientHeight) n.scrollTop = top })
    }
    // Next resets the scroll after it renders the new URL, so put it back a few times as it settles.
    const ts = [0, 60, 200, 450].map(ms => setTimeout(apply, ms))
    return () => ts.forEach(clearTimeout)
  }, [path, sp])
  return null
}
