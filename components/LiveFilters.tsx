'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Search box and filters that update the list as you type (after a short pause), without pressing Search or Enter.
 * The list is still searched on the server one page at a time; this only changes the address, so links and the back button keep working.
 */
export function LiveFilters({ base, q, status, territory, territories, placeholder }: { base: string; q: string; status: string; territory: string; territories: string[]; placeholder: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [text, setText] = useState(q)
  const [st, setSt] = useState(status)
  const [terr, setTerr] = useState(territory)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const go = (nq: string, ns: string, nt: string) => {
    const p = new URLSearchParams()
    if (nq.trim()) p.set('q', nq.trim())
    if (ns) p.set('status', ns)
    if (nt) p.set('territory', nt)
    start(() => router.replace(p.size ? `${base}?${p}` : base, { scroll: false }))
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const type = (v: string) => { setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => go(v, st, terr), 300) }
  const clear = () => { if (timer.current) clearTimeout(timer.current); setText(''); setSt(''); setTerr(''); go('', '', '') }
  return (
    <form className="row" style={{ marginBottom: 12 }} onSubmit={e => { e.preventDefault(); if (timer.current) clearTimeout(timer.current); go(text, st, terr) }}>
      <input className="fld" name="q" value={text} onChange={e => type(e.target.value)} placeholder={placeholder} aria-label="Search doctors" autoComplete="off" />
      <select className="fld" name="status" value={st} onChange={e => { setSt(e.target.value); go(text, e.target.value, terr) }} aria-label="Status"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
      <select className="fld" name="territory" value={terr} onChange={e => { setTerr(e.target.value); go(text, st, e.target.value) }} aria-label="Territory"><option value="">All territories</option>{territories.map(t => <option key={t} value={t}>{t}</option>)}{terr && !territories.includes(terr) && <option value={terr}>{terr}</option>}</select>
      {(text || st || terr) && <button type="button" className="btn auto" onClick={clear}>Clear</button>}
      {pending && <span className="sub" role="status" style={{ alignSelf: 'center' }}>Searching…</span>}
    </form>
  )
}
