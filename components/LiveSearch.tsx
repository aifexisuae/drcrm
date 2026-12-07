'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/** A search box that updates the list as you type (after a short pause), without pressing Search or Enter. The list is still searched on the server a page at a time. */
export function LiveSearch({ base, q, placeholder, label }: { base: string; q: string; placeholder: string; label: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [text, setText] = useState(q)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const go = (v: string) => start(() => router.replace(v.trim() ? `${base}?q=${encodeURIComponent(v.trim())}` : base, { scroll: false }))
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const type = (v: string) => { setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => go(v), 300) }
  return (
    <form className="row" style={{ marginBottom: 12 }} onSubmit={e => { e.preventDefault(); if (timer.current) clearTimeout(timer.current); go(text) }}>
      <input className="fld" name="q" value={text} onChange={e => type(e.target.value)} placeholder={placeholder} aria-label={label} autoComplete="off" />
      {text && <button type="button" className="btn auto" onClick={() => { if (timer.current) clearTimeout(timer.current); setText(''); go('') }}>Clear</button>}
      {pending && <span className="sub" role="status" style={{ alignSelf: 'center' }}>Searching…</span>}
    </form>
  )
}
