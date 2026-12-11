'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/** A search box that updates the list as you type (after a short pause), without pressing Search or Enter. The list is still searched on the server a page at a time. */
export function LiveSearch({ base, q, placeholder, label, select }: { base: string; q: string; placeholder: string; label: string; select?: { name: string; value: string; label: string; options: { value: string; label: string }[] } }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [text, setText] = useState(q)
  const [sel, setSel] = useState(select?.value ?? '')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const go = (v: string, sv: string = sel) => {
    const p = new URLSearchParams()
    if (v.trim()) p.set('q', v.trim())
    if (select && sv) p.set(select.name, sv)
    start(() => router.replace(p.size ? `${base}?${p}` : base, { scroll: false }))
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const type = (v: string) => { setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => go(v), 300) }
  return (
    <form className="row" style={{ marginBottom: 24, position: 'relative' }} onSubmit={e => { e.preventDefault(); if (timer.current) clearTimeout(timer.current); go(text) }}>
      <input className="fld" name="q" value={text} onChange={e => type(e.target.value)} placeholder={placeholder} aria-label={label} autoComplete="off" />
      {select && <select className="fld" name={select.name} value={sel} onChange={e => { setSel(e.target.value); go(text, e.target.value) }} aria-label={select.label}>{select.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}
      {/* Always in the layout (hidden when there is nothing to clear) so the boxes never shift. */}
      <button type="button" className="btn auto" onClick={() => { if (timer.current) clearTimeout(timer.current); setText(''); setSel(''); go('', '') }} disabled={!(text || sel)} tabIndex={(text || sel) ? 0 : -1} aria-hidden={!(text || sel)} style={{ visibility: (text || sel) ? 'visible' : 'hidden' }}>Clear</button>
      {pending && <span className="sub" role="status" style={{ position: 'absolute', left: 2, bottom: -21, fontSize: 12 }}>Searching…</span>}
    </form>
  )
}
