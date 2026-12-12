'use client'
import { useEffect, useRef, useState } from 'react'

type Opt = [string, string]
let cache: Opt[] | null = null
/** The chemist list is sent to the page once (a JSON block) instead of inside every card, so a page of 200 cards stays light. */
const load = (): Opt[] => {
  if (!cache) { try { cache = JSON.parse(document.getElementById('phs-json')?.textContent ?? '[]') } catch { cache = [] } }
  return cache!
}

/** "Belongs to" dropdown. Starts with just the suggested chemist; the full list fills in when you touch it. */
export function ChemistSelect({ name, defaultId, defaultLabel, label }: { name: string; defaultId: string; defaultLabel: string; label: string }) {
  const [val, setVal] = useState(defaultId)
  const [all, setAll] = useState<Opt[] | null>(null)
  const ref = useRef<HTMLSelectElement>(null)
  const open = () => { if (!all) setAll(load()) }
  // "Suggest a match" → "Use this" asks the dropdown to pick a chemist, even before the list is filled in.
  useEffect(() => {
    const el = ref.current; if (!el) return
    const h = (e: Event) => { setAll(load()); setVal((e as CustomEvent<string>).detail) }
    el.addEventListener('chem-pick', h)
    return () => el.removeEventListener('chem-pick', h)
  }, [])
  return (
    <select ref={ref} className="fld" name={name} required value={val} onChange={e => setVal(e.target.value)} onFocus={open} onPointerEnter={open} onMouseDown={open} aria-label={label}>
      <option value="" disabled>Choose a chemist…</option>
      {all ? all.map(([id, l]) => <option key={id} value={id}>{l}</option>) : defaultId ? <option value={defaultId}>{defaultLabel}</option> : null}
    </select>
  )
}
