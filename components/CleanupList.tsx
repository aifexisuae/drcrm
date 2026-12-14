'use client'
import { useState } from 'react'

type Row = { id: string; cells: string[]; active: boolean; blocked: boolean; usedBy: string }

/** The selectable list: tick rows, or take everything that matches the filters; delete needs DELETE typed. */
export function CleanupList(props: {
  kind: string; one: string; headers: string[]; rows: Row[]; filters: Record<string, string>
  totalMatches: number; totalDeletable: number; withText: string
  deleteAction: (fd: FormData) => void | Promise<void>; deactivateAction: (fd: FormData) => void | Promise<void>
}) {
  const { rows, headers } = props
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [all, setAll] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const deletableOnPage = rows.filter(r => !r.blocked)
  const nDelete = all ? props.totalDeletable : [...picked].filter(id => !rows.find(r => r.id === id)?.blocked).length
  const nSelected = all ? props.totalMatches : picked.size
  const toggle = (id: string) => { setAll(false); setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n }) }
  const pagePicked = deletableOnPage.length > 0 && deletableOnPage.every(r => picked.has(r.id))

  return (
    <form>
      <input type="hidden" name="kind" value={props.kind} />
      <input type="hidden" name="mode" value={all ? 'all' : 'ids'} />
      {Object.entries(props.filters).map(([k, v]) => v ? <input key={k} type="hidden" name={'f_' + k} value={v} /> : null)}
      <div className="row" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <label className="cl-opt"><input type="checkbox" checked={pagePicked && !all} onChange={e => { setAll(false); setPicked(e.target.checked ? new Set(deletableOnPage.map(r => r.id)) : new Set()) }} /> Select the deletable ones on this page ({deletableOnPage.length})</label>
        {props.totalDeletable > deletableOnPage.length && (
          <label className="cl-opt"><input type="checkbox" checked={all} onChange={e => { setAll(e.target.checked); if (e.target.checked) setPicked(new Set()) }} /> Select all {props.totalDeletable.toLocaleString('en-IN')} deletable that match the filters</label>
        )}
      </div>
      <div className="tablewrap"><table>
        <thead><tr><th style={{ width: 32 }}></th>{headers.map(h => <th key={h}>{h}</th>)}<th>Used by</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id} className={r.blocked ? 'cl-blocked' : ''}>
              <td><input type="checkbox" name={all ? undefined : 'ids'} value={r.id} checked={all ? !r.blocked : picked.has(r.id)} disabled={r.blocked || all} onChange={() => toggle(r.id)} aria-label={`Select ${r.cells[1] ?? r.cells[0]}`} /></td>
              {r.cells.map((c, i) => <td key={i}>{i === r.cells.length - 1 ? <span className={'chip' + (c === 'Inactive' ? '' : ' green')}>{c}</span> : c}</td>)}
              <td>{r.blocked ? <span className="chip amber">{r.usedBy}</span> : <span className="sub">{r.usedBy}</span>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={headers.length + 2} className="sub" style={{ padding: 16 }}>Nothing matches these filters.</td></tr>}
        </tbody>
      </table></div>
      <div className="row" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' }}>
        <span className="sub">Grey rows are in use and can only be deactivated.</span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" type="submit" formAction={props.deactivateAction} disabled={!nSelected && !all}>Deactivate selected</button>
          <button className="btn danger" type="button" disabled={!nDelete} onClick={() => { setConfirming(true); setTyped('') }}>Delete selected ({nDelete.toLocaleString('en-IN')})</button>
        </div>
      </div>
      {confirming && nDelete > 0 && (
        <div className="cl-confirm" role="alertdialog" aria-label="Confirm delete">
          <b>Delete {nDelete.toLocaleString('en-IN')} {props.one}{nDelete === 1 ? '' : 's'}? This cannot be undone.</b>
          <p className="sub" style={{ margin: '4px 0 10px' }}>{props.withText} Records in use are never deleted.</p>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input className="fld" name="confirm" value={typed} onChange={e => setTyped(e.target.value)} placeholder="Type DELETE" aria-label="Type DELETE to confirm" style={{ maxWidth: 180 }} autoComplete="off" />
            <button className="btn danger" type="submit" formAction={props.deleteAction} disabled={typed.trim() !== 'DELETE'}>Confirm delete</button>
            <button className="btn" type="button" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
    </form>
  )
}
