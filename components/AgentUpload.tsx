'use client'
import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { globMatch, pickDefault, suggestPattern, type UploadDefault } from '@/lib/agent/glob'
import { AgentLive } from '@/components/AgentLive'
import { saveUploadDefault, deleteUploadDefault } from '@/app/o/[slug]/statements/defaults'

type Dist = { id: string; name: string }
const PERIOD: [string, string][] = [['from_filename', 'From the file name, then the file text'], ['from_content', 'From the file text, then the file name'], ['previous_month', 'Previous month'], ['current_month', 'Current month'], ['from_received_month', 'Month of upload']]
const GO: [string, string][] = [['stage', 'Store only'], ['read', 'Store and read (PDF)'], ['extract', 'Store, read and extract']]
type Result = { status: string; reason: string | null; fileId: string | null; saved?: string; error?: string }

/** Upload from this computer, handled by the agent: it fills the details from the person's own defaults, the person confirms, and the live stages follow. */
export function AgentUpload({ slug, dists, defaults, sourceId, canAi, from = 'statements', part = 'upload' }: { slug: string; dists: Dist[]; defaults: UploadDefault[]; sourceId: string; canAi: boolean; from?: 'statements' | 'agent'; part?: 'upload' | 'defaults' }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [hit, setHit] = useState<UploadDefault | null>(null)
  const [f, setF] = useState({ distributor_id: '', kind: 'stock_sale', value_basis: 'ptr', period_mode: 'from_filename', autonomy: 'extract', allow_ai: true })
  const [save, setSave] = useState(false)
  const [pattern, setPattern] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Result | null>(null)
  const [err, setErr] = useState('')
  const [live, setLive] = useState(false)

  const pick = (file: File | undefined) => {
    setRes(null); setErr('')
    if (!file) { setName(''); setHit(null); return }
    setName(file.name)
    const d = pickDefault(defaults, file.name)
    setHit(d)
    if (d) setF({ distributor_id: d.distributor_id ?? '', kind: d.kind, value_basis: d.value_basis, period_mode: d.period_mode, autonomy: d.autonomy, allow_ai: d.allow_ai })
    else setF({ distributor_id: '', kind: 'stock_sale', value_basis: 'ptr', period_mode: 'from_filename', autonomy: 'extract', allow_ai: true })
    setSave(!d); setPattern(d ? d.pattern : suggestPattern(file.name))
  }
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF(x => ({ ...x, [k]: v }))
  const tag = (ok: boolean) => hit ? <span className="live-tag ok">from my default “{hit.pattern}”</span> : (ok ? null : <span className="live-tag ask">choose</span>)
  const autoTag = hit ? tag(true) : (f.distributor_id ? null : <span className="live-tag ok">the agent reads it</span>)
  const pdf = /\.pdf$/i.test(name)
  const matches = useMemo(() => defaults.filter(d => name && globMatch(d.pattern, name)).length, [defaults, name])

  async function send() {
    const file = fileRef.current?.files?.[0]
    if (!file) { setErr('Choose a file first.'); return }
        setErr(''); setBusy(true); setRes(null); setLive(true)
    const fd = new FormData()
    fd.set('file', file); fd.set('slug', slug)
    Object.entries(f).forEach(([k, v]) => fd.set(k, typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v)))
    fd.set('save_default', save ? 'on' : 'off'); fd.set('pattern', pattern)
    try {
      const r = await fetch('/api/agent/upload', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) setErr(j.error ?? 'The upload failed.'); else setRes(j)
    } catch { setErr('The upload could not be sent. Check your connection and try again.') }
    setBusy(false)
  }

  if (part === 'upload') return (
    <div className="card">
      <h2>Upload with the agent</h2>
      <p className="sub">Pick a file from this computer. The agent checks it against your own defaults, fills in the details, and you confirm. Each step shows live below.</p>
      <div className="row">
        <label className="lbl">File (CSV, XLSX or PDF, up to 4 MB)<input ref={fileRef} className="fld" type="file" accept=".csv,.xlsx,.xlsm,.pdf,.txt" onChange={e => pick(e.target.files?.[0])} /></label>
      </div>
      {name && (
        <div style={{ marginTop: 14 }}>
          <p className="sub" style={{ marginBottom: 8 }}>{hit ? `Matched your default “${hit.pattern}”${matches > 1 ? ' (the first of ' + matches + ' that fit)' : ''}. Change anything before sending.` : 'None of your defaults fits this file. Choose the details once and, if you like, save them as a default.'}</p>
          <div className="row">
            <label className="lbl">Distributor {autoTag}
              <select className="fld" value={f.distributor_id} onChange={e => set('distributor_id', e.target.value)}><option value="">Read from the file (recommended)</option>{dists.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
            </label>
            <label className="lbl">Statement type
              <select className="fld" value={f.kind} onChange={e => set('kind', e.target.value)}><option value="invoice">Invoices and credit notes</option><option value="stock_sale">Stock and sale</option></select>
            </label>
            {f.kind === 'stock_sale' && <label className="lbl">Value basis
              <select className="fld" value={f.value_basis} onChange={e => set('value_basis', e.target.value)}><option value="ptr">PTR</option><option value="nrv">NRV</option><option value="statement">Value on the statement</option></select>
            </label>}
            <label className="lbl">Period
              <select className="fld" value={f.period_mode} onChange={e => set('period_mode', e.target.value)}>{PERIOD.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
            <label className="lbl">Agent goes as far as
              <select className="fld" value={f.autonomy} onChange={e => set('autonomy', e.target.value)}>{GO.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            </label>
          </div>
          {pdf && canAi && <label className="lbl" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}><input type="checkbox" checked={f.allow_ai} onChange={e => set('allow_ai', e.target.checked)} /> Allow the AI to help: read this PDF if the direct reader cannot prove it, and name the distributor if the file’s own text does not</label>}
          <div className="row" style={{ marginTop: 12 }}>
            <label className="lbl" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={save} onChange={e => setSave(e.target.checked)} /> {hit ? 'Update my default with these choices' : 'Save as my default for files like'}</label>
            {save && <input className="fld" style={{ maxWidth: 220 }} value={pattern} onChange={e => setPattern(e.target.value)} aria-label="File name pattern" placeholder="ABC*" />}
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            <button type="button" className="btn pri auto" onClick={send} disabled={busy}>{busy ? 'Working…' : 'Send to agent'}</button>
            {err && <span role="alert" style={{ color: '#b91c1c' }}>{err}</span>}
          </div>
        </div>
      )}
      {res && (
        <div className={'flash ' + (res.status === 'failed' ? 'error' : 'ok')} style={{ marginTop: 12 }} role="status">
          {res.status === 'extracted' ? 'Extracted.' : res.status === 'duplicate' ? 'Already uploaded.' : res.status === 'failed' ? 'It failed.' : res.status === 'needs_review' ? 'Needs your review.' : 'Stored.'} {res.reason ?? ''} {res.saved ?? ''} {res.fileId ? <Link href={`/o/${slug}/statements/${res.fileId}`}>Open the statement</Link> : null}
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
