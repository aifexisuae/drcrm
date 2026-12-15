'use client'
import { useState } from 'react'

type Q = { value: string; label: string }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const d = (iso: string) => { const [y, m, dd] = iso.split('-').map(Number); return `${dd} ${MON[m - 1]} ${y}` }
const monthSpan = (ym: string) => {
  const m = /^(\d{4})-(\d{2})$/.exec(ym); if (!m) return ''
  const y = Number(m[1]), mo = Number(m[2]), last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return `${d(`${ym}-01`)} to ${d(`${ym}-${String(last).padStart(2, '0')}`)}`
}

/** Monthly / Quarterly switch with one picker and a plain line saying what will be calculated. Only the visible picker is submitted (month or quarter). */
export function PeriodPicker({ quarters, defaultMonth, note = true }: { quarters: Q[]; defaultMonth: string; note?: boolean }) {
  const [mode, setMode] = useState<'m' | 'q'>('m')
  const [month, setMonth] = useState(defaultMonth)
  const [quarter, setQuarter] = useState(quarters[0]?.value ?? '')
  const q = quarters.find(x => x.value === quarter)
  const span = mode === 'm' ? monthSpan(month) : q ? `${d(q.value.split('|')[0])} to ${d(q.value.split('|')[1])}` : ''
  return (
    <div className="pp">
      <span className="lbl-t">Settlement period</span>
      <div className="pp-seg" role="group" aria-label="Settlement period type">
        <button type="button" className={mode === 'm' ? 'on' : ''} onClick={() => setMode('m')}>Monthly</button>
        <button type="button" className={mode === 'q' ? 'on' : ''} onClick={() => setMode('q')}>Quarterly</button>
      </div>
      {mode === 'm'
        ? <input className="fld" type="month" name="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="Month" />
        : <select className="fld" name="quarter" value={quarter} onChange={e => setQuarter(e.target.value)} aria-label="Quarter">
            {quarters.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}
          </select>}
      <div className="pp-sum"><i />{span ? <span><b>{span}</b>{note ? (mode === 'm' ? '. Monthly doctors only; quarterly doctors are skipped.' : '. Quarterly doctors only; monthly doctors are skipped.') : ''}</span> : <span>Choose a period.</span>}</div>
    </div>
  )
}
