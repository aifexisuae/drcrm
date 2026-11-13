'use client'
import { useEffect, useRef, useState } from 'react'

/** Search box and status filter for the table in the same card. Rows are matched on their text; rows with data-status are matched on the filter. */
export function TableSearch({ placeholder, statuses }: { placeholder: string; statuses?: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState('')
  const [st, setSt] = useState('all')
  useEffect(() => {
    const card = ref.current?.closest('.listcard')
    if (!card) return
    const needle = q.trim().toLowerCase()
    card.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach(tr => {
      const okText = !needle || (tr.textContent ?? '').toLowerCase().includes(needle)
      const okStatus = st === 'all' || tr.dataset.status === st
      tr.hidden = !(okText && okStatus)
    })
  }, [q, st])
  return (
    <div className="toolbar" ref={ref}>
      <label className="search"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3" /></svg>
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder} aria-label="Search" />
      </label>
      {statuses && ['all', ...statuses].map(s => (
        <button key={s} type="button" className={st === s ? 'pill on' : 'pill'} onClick={() => setSt(s)}>{s === 'all' ? 'All' : s.charAt(0).toUpperCase() + s.slice(1)}</button>
      ))}
    </div>
  )
}
