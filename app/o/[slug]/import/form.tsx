'use client'
import { useActionState, useState, startTransition } from 'react'
import { importFile } from './actions'
import type { ImportResult } from '@/lib/import/service'

const NAME = { distributors: 'distributors', doctors: 'doctors', pharmacies: 'chemists', mappings: 'doctor–chemist mappings', products: 'products and prices', chemistcodes: 'chemist codes', hqs: 'HQ / Cities (the list doctors choose from)' } as const

export default function ImportForm({ slug, allowed }: { slug: string; allowed: ('doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs')[] }) {
  const [res, act, pending] = useActionState(importFile.bind(null, slug), null as ImportResult | null)
  // Controlled, and no default: the choice is yours and is kept after each upload (a form otherwise resets to its first option).
  const [kind, setKind] = useState<string>('')
  // Safety: Import works only after "Check file" ran on this same file and type, and asks once more before saving.
  const [fileKey, setFileKey] = useState('')
  const [checkedKey, setCheckedKey] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [ack, setAck] = useState(false)
  const key = `${kind}|${fileKey}`
  const ready = !!res && res.dry && !res.fatal && checkedKey === key && (res.created + (res.updated ?? 0)) > 0 && (!res.warnings?.length || ack)
  // The form is sent by hand (not as a form action) so the browser does not reset the dropdown and the chosen file after each upload.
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
      <h2>Upload a file</h2>
      <div className="row">
        <label className="lbl">What are you importing?
          <select className="fld" name="kind" required value={kind} onChange={e => { setKind(e.target.value); setConfirming(false) }}>
            <option value="" disabled>Choose what you are importing…</option>
            {allowed.map(k => <option key={k} value={k}>{NAME[k]}</option>)}
          </select>
        </label>
        <label className="lbl">File (.csv or .xlsx, max 4 MB)<input className="fld" type="file" name="file" accept=".csv,.xlsx" required onChange={e => { const f = e.target.files?.[0]; setFileKey(f ? `${f.name}|${f.size}|${f.lastModified}` : ''); setConfirming(false) }} /></label>
      </div>
      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn auto" name="mode" value="check" type="submit" disabled={pending}>{pending ? 'Working…' : 'Check file (nothing is saved)'}</button>
        <button className="btn pri auto" type="button" disabled={pending || !ready} title={ready ? '' : 'Click “Check file” first. Import unlocks when the check passes for this file and type.'} onClick={() => setConfirming(true)}>Import</button>
      </div>
      {!ready && !res?.fatal && <small className="muted" style={{ display: 'block', marginTop: 8 }}>Import unlocks after you click “Check file” on the chosen file and type.</small>}
      {confirming && ready && res && (
        <div className="flash error" role="alertdialog" aria-label="Confirm import" style={{ marginTop: 14 }}>
          <b>Import {res.created + (res.updated ?? 0)} row(s) into {NAME[res.kind]}?</b> This saves to your live data.
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn pri auto" name="mode" value="import" type="submit" disabled={pending}>Yes, import into {NAME[res.kind]}</button>
            <button className="btn auto" type="button" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      {res && (
        <div style={{ marginTop: 16 }} role="status">
          {res.fatal ? <div className="flash error">{res.fatal}</div> : (
            <>
              <div className={res.errors.length ? 'flash error' : 'flash ok'}>
                {res.dry ? 'Check complete' : 'Import complete'} for <b>{NAME[res.kind]}</b>: 
                {res.kind === 'doctors' ? <><b>{res.created}</b> {res.dry ? 'new doctor(s) will be created' : 'new doctor(s) created'}, <b>{res.updated ?? 0}</b> {res.dry ? 'existing doctor(s) will be updated' : 'existing doctor(s) updated'}, <b>{res.skipped}</b></> : <><b>{res.created}</b> {res.dry ? 'row(s) are ready to import' : 'row(s) imported'}, <b>{res.skipped}</b></>} row(s) {res.dry ? 'would be skipped' : 'skipped'}.
                {res.dry && (res.created > 0 || (res.updated ?? 0) > 0) && ' Click Import to save them.'}
                {!res.dry && res.kind === 'mappings' && res.created > 0 && ' The mappings are proposals: a second person must approve them.'}
              </div>
              {res.dry && res.warnings && res.warnings.length > 0 && (
                <div className="flash error" style={{ marginTop: 10 }}>
                  <b>Please check before importing:</b>
                  <ul style={{ margin: '6px 0 0 18px' }}>{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                  <label style={{ display: 'block', marginTop: 8 }}><input type="checkbox" name="ack" value="1" checked={ack} onChange={e => setAck(e.target.checked)} /> I have checked, and this is the right file and type.</label>
                </div>
              )}
              {res.dry && res.sample && res.sample.rows.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{res.created + (res.updated ?? 0)} row(s) will go into {NAME[res.kind]}</div>
                  <small className="muted">First {res.sample.rows.length} row(s) of the file:</small>
                  <div className="scroll"><table>
                    <thead><tr>{res.sample.cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
                    <tbody>{res.sample.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c || '—'}</td>)}</tr>)}</tbody>
                  </table></div>
                </div>
              )}
              {res.errors.length > 0 && (
                <div className="scroll"><table>
                  <thead><tr><th>Row</th><th>Why it was skipped</th></tr></thead>
                  <tbody>{res.errors.slice(0, 200).map((e, i) => <tr key={i}><td>{e.row || '—'}</td><td>{e.message}</td></tr>)}</tbody>
                </table>{res.errors.length > 200 && <small>First 200 shown.</small>}</div>
              )}
            </>
          )}
        </div>
      )}
    </form>
  )
}
