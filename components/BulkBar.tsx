'use client'
import { useEffect, useState } from 'react'

/** Toolbar for ticking exception cards. The checkboxes live in the cards (class "bulk-pick", form="bulk") and are found by the page. */
export function BulkBar({ formId, action, kinds, file }: { formId: string; action: (fd: FormData) => void | Promise<void>; kinds: { key: string; label: string; count: number }[]; file?: string }) {
  const [n, setN] = useState(0)
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>('input.bulk-pick')]
  const recount = () => setN(boxes().filter(b => b.checked).length)
  useEffect(() => { const h = () => recount(); document.addEventListener('change', h); return () => document.removeEventListener('change', h) }, [])
  const select = (kind: string | null) => { boxes().forEach(b => { b.checked = kind === null ? false : kind === '*' || b.dataset.kind === kind }); recount() }
  return (
    <form id={formId} action={action} className="card bulkbar" onSubmit={() => boxes().filter(b => b.checked).forEach(b => { const c = b.closest<HTMLElement>('.exc'); if (c) c.style.display = 'none' })}>
      {file && <input type="hidden" name="file" value={file} />}
      <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b>Bulk actions</b>
        <button type="button" className="btn sm" onClick={() => select('*')}>Select all shown</button>
        {kinds.map(k => <button key={k.key} type="button" className="btn sm" onClick={() => select(k.key)}>Select {k.label} ({k.count})</button>)}
        <button type="button" className="btn sm" onClick={() => select(null)}>Clear</button>
        <span className="chip">{n} selected</span>
      </div>
      <div className="row" style={{ marginTop: 10, alignItems: 'flex-end' }}>
        <label className="lbl" style={{ flex: 1 }}>Reason for excluding the selected lines (required)
          <input className="fld" name="reason" minLength={5} maxLength={300} placeholder="e.g. not one of our chemists" required />
        </label>
        <button className="btn danger auto" disabled={!n} onClick={e => { if (!confirm(`Exclude ${n} line(s) from every calculation?`)) e.preventDefault() }}>Exclude {n || ''} selected</button>
      </div>
    </form>
  )
}
