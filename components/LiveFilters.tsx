'use client'
import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'

/**
 * Search box and filters that update the list as you type (after a short pause), without pressing Search or Enter.
 * The list is still searched on the server one page at a time; this only changes the address, so links and the back button keep working.
 */
export function LiveFilters({ base, q, status, territory, territories, hq, hqs, placeholder }: { base: string; q: string; status: string; territory: string; territories: string[]; hq: string; hqs: string[]; placeholder: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [text, setText] = useState(q)
  const [st, setSt] = useState(status)
  const [terr, setTerr] = useState(territory)
  const [hqv, setHqv] = useState(hq)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const go = (nq: string, ns: string, nt: string, nh: string = hqv) => {
    const p = new URLSearchParams()
    if (nq.trim()) p.set('q', nq.trim())
    if (ns) p.set('status', ns)
    if (nt) p.set('territory', nt)
    if (nh) p.set('hq', nh)
    start(() => router.replace(p.size ? `${base}?${p}` : base, { scroll: false }))
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const type = (v: string) => { setText(v); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => go(v, st, terr, hqv), 300) }
  const clear = () => { if (timer.current) clearTimeout(timer.current); setText(''); setSt(''); setTerr(''); setHqv(''); go('', '', '', '') }
  return (
    <form className="row" style={{ marginBottom: 24, position: 'relative' }} onSubmit={e => { e.preventDefault(); if (timer.current) clearTimeout(timer.current); go(text, st, terr, hqv) }}>
      <input className="fld" name="q" value={text} onChange={e => type(e.target.value)} placeholder={placeholder} aria-label="Search doctors" autoComplete="off" />
      <select className="fld" name="status" value={st} onChange={e => { setSt(e.target.value); go(text, e.target.value, terr, hqv) }} aria-label="Status"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
      <select className="fld" name="territory" value={terr} onChange={e => { setTerr(e.target.value); go(text, st, e.target.value, hqv) }} aria-label="Territory"><option value="">All territories</option>{territories.map(t => <option key={t} value={t}>{t}</option>)}{terr && !territories.includes(terr) && <option value={terr}>{terr}</option>}</select>
      <select className="fld" name="hq" value={hqv} onChange={e => { setHqv(e.target.value); go(text, st, terr, e.target.value) }} aria-label="HQ / City"><option value="">All HQ / Cities</option>{hqs.map(t => <option key={t} value={t}>{t}</option>)}{hqv && !hqs.includes(hqv) && <option value={hqv}>{hqv}</option>}</select>
      {/* Always in the layout (hidden when there is nothing to clear) so the boxes never shift when a filter is picked. */}
      <button type="button" className="btn auto" onClick={clear} disabled={!(text || st || terr || hqv)} tabIndex={(text || st || terr || hqv) ? 0 : -1} aria-hidden={!(text || st || terr || hqv)} style={{ visibility: (text || st || terr || hqv) ? 'visible' : 'hidden' }}>Clear</button>
      {pending && <span className="sub" role="status" style={{ position: 'absolute', left: 2, bottom: -21, fontSize: 12 }}>Searching…</span>}
    </form>
  )
}
