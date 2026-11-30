'use client'
import { useRef, useState } from 'react'
import Link from 'next/link'
import type { UploadDefault } from '@/lib/agent/glob'
import { AgentLive } from '@/components/AgentLive'
import { saveUploadDefault, deleteUploadDefault } from '@/app/o/[slug]/statements/defaults'

type Dist = { id: string; name: string }
const PERIOD: [string, string][] = [['from_filename', 'From the file name, then the file text'], ['from_content', 'From the file text, then the file name'], ['previous_month', 'Previous month'], ['current_month', 'Current month'], ['from_received_month', 'Month of upload']]
const GO: [string, string][] = [['stage', 'Store only'], ['read', 'Store and read (PDF)'], ['extract', 'Store, read and extract']]
type Result = { status: string; reason: string | null; fileId: string | null; saved?: string; error?: string }

/** Upload from this computer, handled by the agent: it fills the details from the person's own defaults, the person confirms, and the live stages follow. */
export function AgentUpload({ slug, dists, defaults, sourceId, from = 'statements', part = 'upload' }: { slug: string; dists: Dist[]; defaults: UploadDefault[]; sourceId: string; canAi?: boolean; aiHelp?: boolean; from?: 'statements' | 'agent'; part?: 'upload' | 'defaults' }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [dist, setDist] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Result | null>(null)
  const [err, setErr] = useState('')
  const [live, setLive] = useState(false)

  const pick = (file: File | undefined) => { setRes(null); setErr(''); setDist(''); setName(file ? file.name : '') }

  /** The agent always reads the distributor from the file, and goes all the way (store, read, extract). The server decides whether the AI helps. */
  async function send(distributorId = '') {
    const file = fileRef.current?.files?.[0]
    if (!file) { setErr('Choose a file first.'); return }
    setErr(''); setBusy(true); setRes(null); setLive(true)
    const fd = new FormData()
    fd.set('file', file); fd.set('slug', slug); fd.set('distributor_id', distributorId)
    try {
      const r = await fetch('/api/agent/upload', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) setErr(j.error ?? 'The upload failed.'); else setRes(j)
    } catch { setErr('The upload could not be sent. Check your connection and try again.') }
    setBusy(false)
  }
  const needsDistributor = !!res && res.status === 'needs_review' && !res.fileId && /distributor/i.test(res.reason ?? '')

  if (part === 'upload') return (
    <div className="card">
      <h2>Upload with the agent</h2>
      <p className="sub">Pick a file from this computer. The agent reads the distributor and the period from the file, stores it, reads it and extracts it. Each step shows live below.</p>
      <div className="row">
        <label className="lbl">File (CSV, XLSX or PDF, up to 4 MB)<input ref={fileRef} className="fld" type="file" accept=".csv,.xlsx,.xlsm,.pdf,.txt" onChange={e => pick(e.target.files?.[0])} /></label>
      </div>
      {name && (
        <div className="row" style={{ marginTop: 12 }}>
          <button type="button" className="btn pri auto" onClick={() => send()} disabled={busy}>{busy ? 'Working…' : 'Run with agent'}</button>
          {err && <span role="alert" style={{ color: '#b91c1c' }}>{err}</span>}
        </div>
      )}
      {needsDistributor && (
        <div className="flash error" style={{ marginTop: 12 }} role="status">
          The agent could not tell which distributor this file is from. Choose it and run again.
          <div className="row" style={{ marginTop: 10 }}>
            <select className="fld" value={dist} onChange={e => setDist(e.target.value)} aria-label="Distributor"><option value="">Choose the distributor…</option>{dists.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
            <button type="button" className="btn pri auto" disabled={!dist || busy} onClick={() => send(dist)}>Run again</button>
          </div>
        </div>
      )}
      {res && !needsDistributor && (
        <div className={'flash ' + (res.status === 'failed' ? 'error' : 'ok')} style={{ marginTop: 12 }} role="status">
          {res.status === 'extracted' ? 'Extracted.' : res.status === 'duplicate' ? 'Already uploaded.' : res.status === 'failed' ? 'It failed.' : res.status === 'needs_review' ? 'Needs your review.' : 'Stored.'} {res.reason ?? ''} {res.fileId ? <Link href={`/o/${slug}/statements/${res.fileId}`}>Open the statement</Link> : null}
        </div>
      )}
      {live && <div style={{ marginTop: 14 }}><AgentLive sourceId={sourceId} /></div>}
    </div>
  )
  return (
    <div className="card">
      <h2>My defaults</h2>
      <p className="sub">Saved for you in this organisation and private to you. The first row (lowest order) whose pattern fits the file name is used. “*” is a wildcard and “|” separates alternatives.</p>
      {!defaults.length ? <div className="empty">None yet. Save one when you upload a file, or add it here.</div> : (
        <table>
          <thead><tr><th>Order</th><th>Pattern</th><th>Distributor</th><th>Type</th><th>Period</th><th>Agent goes as far as</th><th /></tr></thead>
          <tbody>{defaults.map(d => (
            <tr key={d.id}>
              <td>{d.position}</td><td><code>{d.pattern}</code></td><td>{d.distributor_id ? (dists.find(x => x.id === d.distributor_id)?.name ?? '—') : 'Read from the file'}</td>
              <td>{d.kind === 'stock_sale' ? `Stock and sale (${d.value_basis.toUpperCase()})` : 'Invoices'}</td>
              <td>{PERIOD.find(p => p[0] === d.period_mode)?.[1]}</td><td>{GO.find(g => g[0] === d.autonomy)?.[1]}{d.allow_ai ? ', AI allowed' : ''}</td>
              <td><form action={deleteUploadDefault.bind(null, slug, d.id, from)}><button className="btn sm" type="submit">Remove</button></form></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <details style={{ marginTop: 12 }}>
        <summary className="btn sm" style={{ display: 'inline-block' }}>Add a default</summary>
        <form action={saveUploadDefault.bind(null, slug)} style={{ marginTop: 10 }}>
          <input type="hidden" name="from" value={from} />
          <div className="row">
            <label className="lbl">File name pattern<input className="fld" name="pattern" required maxLength={120} placeholder="ABC*" /></label>
            <label className="lbl">Distributor<select className="fld" name="distributor_id" defaultValue=""><option value="">Read from the file (recommended)</option>{dists.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            <label className="lbl">Statement type<select className="fld" name="kind" defaultValue="stock_sale"><option value="invoice">Invoices and credit notes</option><option value="stock_sale">Stock and sale</option></select></label>
            <label className="lbl">Value basis (stock and sale)<select className="fld" name="value_basis" defaultValue="ptr"><option value="ptr">PTR</option><option value="nrv">NRV</option><option value="statement">Value on the statement</option></select></label>
            <label className="lbl">Period<select className="fld" name="period_mode" defaultValue="from_filename">{PERIOD.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="lbl">Agent goes as far as<select className="fld" name="autonomy" defaultValue="extract">{GO.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label className="lbl">Order<input className="fld" name="position" type="number" min={1} max={9999} defaultValue={100} /></label>
          </div>
          <div className="row" style={{ marginTop: 10 }}><button className="btn pri auto" type="submit">Save default</button></div>
        </form>
      </details>
    </div>
  )
}
