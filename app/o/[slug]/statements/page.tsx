import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { day, when } from '@/lib/format'
import { uploadStatement } from './actions'
import { Submit } from '@/components/Submit'
import { AgentUpload } from '@/components/AgentUpload'
import { ensureLocalSource } from '@/lib/agent/run'
import { supabaseAdmin } from '@/lib/supabase/admin'
import type { UploadDefault } from '@/lib/agent/glob'

const chip = (s: string) => s === 'extracted' ? 'chip green' : s === 'failed' ? 'chip red' : s === 'needs_review' ? 'chip amber' : 'chip blue'

export default async function Statements({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/statements`)
  requirePerm(ctx, 'statements.view')
  const upload = can(ctx, 'statements.upload')
  const [{ data: files }, { data: dists }, team] = await Promise.all([
    ctx.sb.from('statement_files').select('id,distributor_id,filename,period_start,period_end,status,row_count,uploaded_by,created_at,kind,filed').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(200),
    ctx.sb.from('distributors').select('id,name,active').eq('org_id', ctx.org.id).order('name'),
    people(ctx),
  ])
  const mine = upload ? (await ctx.sb.from('user_upload_defaults').select('id,pattern,distributor_id,kind,value_basis,period_mode,autonomy,allow_ai,position').eq('org_id', ctx.org.id).eq('user_id', ctx.user.id).order('position')).data ?? [] : []
  const localSource = upload && dists?.some(d => d.active) ? await ensureLocalSource(supabaseAdmin(), ctx.org.id).catch(() => '') : ''
  const aiOn = upload ? ((await ctx.sb.from('ai_model_configs').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('enabled', true)).count ?? 0) > 0 : false
  const dn = (id: string) => dists?.find(d => d.id === id)?.name ?? id.slice(0, 8)
  return (
    <main>
      <h1>Distributor statements</h1>
      <p className="sub">Upload each distributor’s sales statement. The original file is kept unchanged. You confirm the column mapping before anything is imported.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {upload && localSource && <AgentUpload slug={slug} dists={(dists ?? []).filter(d => d.active).map(d => ({ id: d.id, name: d.name }))} defaults={mine as UploadDefault[]} sourceId={localSource} canAi={aiOn} />}
      {upload && (
        <form className="card" action={uploadStatement.bind(null, slug)}>
          <h2>Upload a statement manually</h2>
          {!dists?.some(d => d.active) ? <div className="empty">Add a distributor first (Masters → Distributors).</div> : (
            <>
              <div className="row">
                <label className="lbl">Distributor
                  <select className="fld" name="distributor_id" required defaultValue="">
                    <option value="" disabled>Choose…</option>
                    {dists?.filter(d => d.active).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                <label className="lbl">Statement type
                  <select className="fld" name="kind" defaultValue="invoice">
                    <option value="invoice">Invoices and credit notes</option>
                    <option value="stock_sale">Stock and sale (product-wise, with free quantity)</option>
                  </select>
                </label>
                <label className="lbl">Value for stock and sale
                  <select className="fld" name="value_basis" defaultValue="ptr">
                    <option value="ptr">PTR (sale qty × PTR from the product list)</option>
                    <option value="nrv">NRV (sale qty × NRV from the product list)</option>
                    <option value="statement">Value printed on the statement (distributor’s own sale value)</option>
                  </select>
                </label>
                <label className="lbl">Period from<input className="fld" type="date" name="period_start" required /></label>
                <label className="lbl">Period to<input className="fld" type="date" name="period_end" required /></label>
              </div>
              <div className="row" style={{ marginTop: 14 }}>
                <label className="lbl">File (CSV, XLSX or PDF, up to 4 MB)<input className="fld" type="file" name="file" accept=".csv,.xlsx,.xlsm,.pdf,.txt" required /></label>
                <Submit className="btn pri auto">Upload</Submit>
              </div>
            </>
          )}
        </form>
      )}
      <div className="card scroll">
        {!files?.length ? <div className="empty">No statements uploaded yet.</div> : (
          <table>
            <thead><tr><th>File</th><th>Distributor</th><th>Period</th><th>Status</th><th>Lines</th><th>Uploaded</th><th /></tr></thead>
            <tbody>
              {files.map(x => (
                <tr key={x.id}>
                  <td>{x.filename}{x.kind === 'stock_sale' ? <><br /><small>Stock and sale</small></> : null}</td><td>{dn(x.distributor_id)}</td><td>{day(x.period_start)} – {day(x.period_end)}</td>
                  <td><span className={chip(x.status)}>{x.status.replace('_', ' ')}</span>{x.filed && x.filed !== 'incoming' ? <><br /><small>Filed: {x.filed}</small></> : null}</td>
                  <td>{x.row_count ?? '—'}</td>
                  <td>{when(x.created_at)}<br /><small>{nameOf(team, x.uploaded_by)}</small></td>
                  <td><Link className="btn sm" href={`/o/${slug}/statements/${x.id}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
