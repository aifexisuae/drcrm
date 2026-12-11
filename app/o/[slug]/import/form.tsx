'use client'
import { useActionState, useState, startTransition } from 'react'
import { importFile } from './actions'
import type { ImportResult } from '@/lib/import/service'

const NAME = { distributors: 'distributors', doctors: 'doctors', pharmacies: 'chemists', mappings: 'doctor–chemist mappings', products: 'products and prices', chemistcodes: 'chemist codes', hqs: 'HQ / Cities (the list doctors choose from)' } as const

export default function ImportForm({ slug, allowed }: { slug: string; allowed: ('doctors' | 'pharmacies' | 'mappings' | 'distributors' | 'products' | 'chemistcodes' | 'hqs')[] }) {
  const [res, act, pending] = useActionState(importFile.bind(null, slug), null as ImportResult | null)
  // Controlled, and no default: the choice is yours and is kept after each upload (a form otherwise resets to its first option).
  const [kind, setKind] = useState<string>('')
  // The form is sent by hand (not as a form action) so the browser does not reset the dropdown and the chosen file after each upload.
  return (
    <form encType="multipart/form-data" className="card" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter); startTransition(() => act(fd)) }}>
      <h2>Upload a file</h2>
      <div className="row">
        <label className="lbl">What are you importing?
          <select className="fld" name="kind" required value={kind} onChange={e => setKind(e.target.value)}>
            <option value="" disabled>Choose what you are importing…</option>
            {allowed.map(k => <option key={k} value={k}>{NAME[k]}</option>)}
          </select>
        </label>
        <label className="lbl">File (.csv or .xlsx, max 4 MB)<input className="fld" type="file" name="file" accept=".csv,.xlsx" required /></label>
      </div>
      <div className="row" style={{ marginTop: 14 }}>
        <button className="btn auto" name="mode" value="check" type="submit" disabled={pending}>{pending ? 'Working…' : 'Check file (nothing is saved)'}</button>
        <button className="btn pri auto" name="mode" value="import" type="submit" disabled={pending}>Import</button>
      </div>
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
