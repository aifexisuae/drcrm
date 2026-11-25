'use client'
import { useEffect, useRef, useState } from 'react'

export const clean = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
function lev(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (cur[j] < low) low = cur[j] }
    if (low > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}
/** Every typed word must be found in the row: inside a word, or within 1 to 2 typos of a word (or of its start), so "salbutamol" finds "Salbutamol" and "balaji medicl" finds "Balaji Medical". */
export function rowMatches(rowText: string, words: string[], tokens: string[]): boolean {
  return tokens.every(t => {
    if (rowText.includes(t)) return true
    if (t.length < 4) return false
    const max = t.length >= 8 ? 2 : 1
    return words.some(w => w.length >= 3 && (lev(t, w, max) <= max || (w.length > t.length && lev(t, w.slice(0, t.length), max) <= max)))
  })
}

/** Search box and status filter for the table in the same card. Rows are matched on all of their text, typos allowed; rows with data-status are matched on the filter. */
export function TableSearch({ placeholder, statuses }: { placeholder: string; statuses?: string[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [q, setQ] = useState('')
  const [st, setSt] = useState('all')
  useEffect(() => {
    const card = ref.current?.closest('.listcard')
    if (!card) return
    const tokens = clean(q).split(' ').filter(Boolean)
    const timer = setTimeout(() => {
      card.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach(tr => {
        const text = clean(tr.textContent ?? '')
        const okText = !tokens.length || rowMatches(text, text.split(' '), tokens)
        const okStatus = st === 'all' || tr.dataset.status === st
        tr.hidden = !(okText && okStatus)
      })
    }, 120)
    return () => clearTimeout(timer)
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
