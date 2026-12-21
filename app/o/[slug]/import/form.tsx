'use client'
import { useActionState, useState, startTransition } from 'react'
import { importFile } from './actions'
import type { ImportResult } from '@/lib/import/service'

type K = 'doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs' | 'territories' | 'mrs' | 'productmrs' | 'doctormrs' | 'mrtargets'
const NAME = { distributors: 'distributors', doctors: 'doctors', pharmacies: 'chemists', mappings: 'doctor–chemist mappings', products: 'products and prices', chemistcodes: 'chemist codes', hqs: 'HQ / Cities (the list doctors choose from)', territories: 'Territories (the list doctors and MRs choose from)', mrs: 'MRs and the territories they cover', productmrs: 'product to MR links', doctormrs: 'doctor to MR links', mrtargets: 'MR targets' } as const
// Tiles in the suggested import order: a short title and a one-line hint each.
const TILES: { k: K; title: string; hint: string }[] = [
  { k: 'distributors', title: 'Distributors', hint: 'Stockists you settle with' },
  { k: 'hqs', title: 'HQ / Cities', hint: 'List doctors choose from' },
  { k: 'territories', title: 'Territories', hint: 'List doctors and MRs choose from' },
  { k: 'mrs', title: 'MRs', hint: 'New, or update by code' },
  { k: 'mrtargets', title: 'MR targets', hint: 'Monthly target per MR and product' },
  { k: 'productmrs', title: 'Product to MR', hint: 'Which MRs handle a product' },
  { k: 'doctormrs', title: 'Doctor to MR', hint: 'Which MRs look after a doctor' },
  { k: 'doctors', title: 'Doctors', hint: 'New, or update by code' },
  { k: 'pharmacies', title: 'Chemists', hint: 'Pharmacies and aliases' },
  { k: 'chemistcodes', title: 'Chemist codes', hint: 'Distributor’s own codes' },
  { k: 'mappings', title: 'Mappings', hint: 'Doctor ↔ chemist links' },
  { k: 'products', title: 'Products and prices', hint: 'NRV and PTR by date' },
]
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

export default function ImportForm({ slug, allowed }: { slug: string; allowed: K[] }) {
  const [res, act, pending] = useActionState(importFile.bind(null, slug), null as ImportResult | null)
  // No default: the choice is yours and is kept after each upload.
  const [kind, setKind] = useState<string>('')
  // Safety: Import works only after "Check file" ran on this same file and type, and asks once more before saving.
  const [fileKey, setFileKey] = useState('')
  const [fileInfo, setFileInfo] = useState('')
  const [checkedKey, setCheckedKey] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [ack, setAck] = useState(false)
  const key = `${kind}|${fileKey}`
  const ready = !!res && res.dry && !res.fatal && checkedKey === key && (res.created + (res.updated ?? 0)) > 0 && (!res.warnings?.length || ack)
  const checked = !!res && res.dry && !res.fatal && checkedKey === key
  const steps = ['Choose type', 'Choose file', 'Check', 'Import']
  const done = [!!kind, !!fileKey, checked, !!res && !res.dry && !res.fatal]
  const cur = done.findIndex(d => !d)
  const todo = res ? res.created + (res.updated ?? 0) : 0
  // The form is sent by hand (not as a form action) so the browser does not reset the chosen type and file after each upload.
  return (
    <form encType="multipart/form-data" className="card" onSubmit={e => {
      e.preventDefault()
      const sub = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      if (sub?.value === 'import' && !ready) return
      const fd = new FormData(e.currentTarget, sub)
      if (sub?.value === 'check') { setCheckedKey(key); setAck(false) }
      setConfirming(false)
      startTransition(() => act(fd))
    }}>
      <div className="imp-steps" aria-label="Steps">
        {steps.map((s, i) => (
          <span key={s} style={{ display: 'contents' }}>
            <span className={`imp-step ${done[i] ? 'done' : i === cur ? 'on' : ''}`}><b>{done[i] ? '✓' : i + 1}</b>{s}</span>
            {i < steps.length - 1 && <span className="imp-line" />}
          </span>
        ))}
      </div>

      <p className="imp-cap" id="imp-what">What are you importing?</p>
      <input type="hidden" name="kind" value={kind} />
      <div className="imp-tiles" role="radiogroup" aria-labelledby="imp-what">
        {TILES.filter(t => allowed.includes(t.k)).map((t, i) => (
          <button key={t.k} type="button" role="radio" aria-checked={kind === t.k} className={`imp-tile${kind === t.k ? ' sel' : ''}`} onClick={() => { setKind(t.k); setConfirming(false) }}>
            <span className="imp-tt"><span className="imp-n">{i + 1}</span>{t.title}{kind === t.k && <span className="imp-tick">✓</span>}</span>
            <span className="imp-h">{t.hint}</span>
          </button>
        ))}
      </div>

      <p className="imp-cap">File (.csv or .xlsx, max 4 MB)</p>
      <label className="imp-drop">
        <span className="imp-ico" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 14h6M9 17h4" /></svg></span>
        <span style={{ flex: 1 }}>
          {fileInfo ? <><b style={{ display: 'block', fontSize: 14 }}>{fileInfo.split('|')[0]}</b><small className="muted">{fileInfo.split('|')[1]} · selected</small></> : <><b style={{ display: 'block', fontSize: 14 }}>Drop a file here, or click to choose</b><small className="muted">.csv or .xlsx, up to 4 MB</small></>}
        </span>
        <span className="imp-replace">{fileInfo ? 'Replace file' : 'Choose file'}</span>
        <input type="file" name="file" accept=".csv,.xlsx" required aria-label="File to import" onChange={e => { const f = e.target.files?.[0]; setFileKey(f ? `${f.name}|${f.size}|${f.lastModified}` : ''); setFileInfo(f ? `${f.name}|${size(f.size)}` : ''); setConfirming(false) }} />
      </label>

      <div className="imp-actions">
        <button className="btn auto" name="mode" value="check" type="submit" disabled={pending || !kind || !fileKey}>{pending ? 'Working…' : <>Check file <span className="muted" style={{ fontWeight: 400 }}>· nothing is saved</span></>}</button>
        <button className="btn pri auto" type="button" disabled={pending || !ready} title={ready ? '' : 'Click “Check file” first. Import unlocks when the check passes for this file and type.'} onClick={() => setConfirming(true)}>{!ready && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>}Import</button>
        {!ready && !res?.fatal && <small className="muted">{!kind || !fileKey ? 'Choose a type and a file, then click Check file.' : 'Import unlocks after Check passes for this file and type.'}</small>}
      </div>

      {confirming && ready && res && (
        <div className="imp-confirm" role="alertdialog" aria-label="Confirm import">
          <span style={{ flex: '1 1 260px' }}><b>Import {todo} row(s) into {NAME[res.kind]}?</b> <span style={{ color: '#cbd5e1' }}>This saves to your live data.{(res.kind === 'doctors' || res.kind === 'hqs') && ' New records can be undone afterwards.'}</span></span>
          <button className="btn pri auto" name="mode" value="import" type="submit" disabled={pending}>Yes, import into {NAME[res.kind]}</button>
          <button className="btn auto" type="button" onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      )}

      {res && (
        <div className="imp-res" role="status">
          {res.fatal ? <div className="flash error" style={{ marginBottom: 0 }}>{res.fatal}</div> : (
            <>
              <div className={`imp-head ${res.errors.length && !todo ? 'bad' : 'good'}`}>
                <span className="imp-ok">{res.dry ? (todo ? '✓' : '!') : '✓'}</span>
                <span>
                  <b>{res.dry ? (todo ? 'Check passed – nothing has been saved yet' : 'Check finished – nothing to import') : 'Import complete'}</b>
                  <small className="muted" style={{ display: 'block' }}>
                    {res.dry ? 'Check complete' : 'Import complete'} for <b>{NAME[res.kind]}</b>:{' '}
                    {res.kind === 'doctors' ? <><b>{res.created}</b> {res.dry ? 'new doctor(s) will be created' : 'new doctor(s) created'}, <b>{res.updated ?? 0}</b> {res.dry ? 'existing doctor(s) will be updated' : 'existing doctor(s) updated'}, <b>{res.skipped}</b></> : <><b>{res.created}</b> {res.dry ? 'row(s) are ready to import' : 'row(s) imported'}, <b>{res.skipped}</b></>} row(s) {res.dry ? 'would be skipped' : 'skipped'}.
                    {!res.dry && res.kind === 'mappings' && res.created > 0 && ' The mappings are proposals: a second person must approve them.'}
                  </small>
                </span>
              </div>
              <div className="imp-stats">
                <div className="imp-stat g"><b>{res.created}</b><span>{res.kind === 'doctors' ? (res.dry ? 'new doctors will be created' : 'new doctors created') : (res.dry ? 'rows ready to import' : 'rows imported')}</span></div>
                {res.kind === 'doctors' && <div className="imp-stat i"><b>{res.updated ?? 0}</b><span>{res.dry ? 'existing doctors will be updated' : 'existing doctors updated'}</span></div>}
                <div className="imp-stat n"><b>{res.skipped}</b><span>{res.dry ? 'rows would be skipped' : 'rows skipped'}</span></div>
              </div>
              {res.dry && res.warnings && res.warnings.length > 0 && (
                <div className="imp-warn">
                  <b>Please check before importing</b>
                  <ul style={{ margin: '6px 0 0 18px' }}>{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                  <label style={{ display: 'block', marginTop: 8 }}><input type="checkbox" name="ack" value="1" checked={ack} onChange={e => setAck(e.target.checked)} /> I have checked, and this is the right file and type.</label>
                </div>
              )}
              {res.dry && res.sample && res.sample.rows.length > 0 && (
                <div className="imp-box">
                  <div style={{ padding: '10px 14px', fontSize: 13 }}><b>{todo} row(s) will go into {NAME[res.kind]}</b> <small className="muted">· first {res.sample.rows.length} row(s) of the file</small></div>
                  <div className="scroll"><table>
                    <thead><tr>{res.sample.cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
                    <tbody>{res.sample.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c || '—'}</td>)}</tr>)}</tbody>
                  </table></div>
                </div>
              )}
              {res.errors.length > 0 && (
                <div className="imp-box">
                  <div style={{ padding: '10px 14px', fontSize: 13 }}><b>{res.errors.length} row(s) {res.dry ? 'would be skipped' : 'skipped'}</b></div>
                  <div className="scroll"><table>
                    <thead><tr><th>Row</th><th>Why it was skipped</th></tr></thead>
                    <tbody>{res.errors.slice(0, 200).map((e, i) => <tr key={i}><td>{e.row || '—'}</td><td>{e.message}</td></tr>)}</tbody>
                  </table>{res.errors.length > 200 && <small style={{ padding: 10, display: 'block' }}>First 200 shown.</small>}</div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </form>
  )
}
