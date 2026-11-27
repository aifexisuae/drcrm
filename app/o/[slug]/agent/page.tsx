import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { when } from '@/lib/format'
import { SOURCE_LABEL, type SourceType } from '@/lib/agent/rules'
import { createSource, runNow, runAllNow, setSourceEnabled, itemAction } from './actions'
import { Submit } from '@/components/Submit'
import { AgentUpload } from '@/components/AgentUpload'
import { uploadStatement } from '../statements/actions'
import { ensureLocalSource } from '@/lib/agent/run'
import { supabaseAdmin } from '@/lib/supabase/admin'
import type { UploadDefault } from '@/lib/agent/glob'

const STATUS: Record<string, { label: string; cls: string }> = {
  staged: { label: 'Staged', cls: 'chip blue' }, read: { label: 'PDF read', cls: 'chip blue' }, extracted: { label: 'Extracted', cls: 'chip green' },
  needs_review: { label: 'Needs review', cls: 'chip amber' }, failed: { label: 'Failed', cls: 'chip red' }, skipped: { label: 'No rule', cls: 'chip' },
  duplicate: { label: 'Already had', cls: 'chip' }, dismissed: { label: 'Dismissed', cls: 'chip' }, new: { label: 'Waiting', cls: 'chip' },
}

export const maxDuration = 300

export default async function Agent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/agent`)
  requirePerm(ctx, 'agent.view')
  const manage = can(ctx, 'agent.manage')
  const [{ data: sources }, { data: attention }, { data: recent }] = await Promise.all([
    ctx.sb.from('agent_sources').select('id,name,type,enabled,interval_minutes,last_run_at,last_status,last_error,next_run_at').neq('type', 'local').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('agent_items').select('id,source_id,filename,sender,subject,status,reason,statement_file_id,created_at').eq('org_id', ctx.org.id).in('status', ['needs_review', 'failed', 'skipped']).order('created_at', { ascending: false }).limit(50),
    ctx.sb.from('agent_items').select('id,source_id,filename,status,reason,statement_file_id,created_at').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(30),
  ])
  // The same upload card as on the Statements page, for people who may upload statements.
  const canUpload = can(ctx, 'statements.upload')
  const { data: dists } = canUpload ? await ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).eq('active', true).order('name') : { data: null }
  const mine = canUpload ? (await ctx.sb.from('user_upload_defaults').select('id,pattern,distributor_id,kind,value_basis,period_mode,autonomy,allow_ai,position').eq('org_id', ctx.org.id).eq('user_id', ctx.user.id).order('position')).data ?? [] : []
  const localSource = canUpload && dists?.length ? await ensureLocalSource(supabaseAdmin(), ctx.org.id).catch(() => '') : ''
  const aiOn = canUpload ? ((await ctx.sb.from('ai_model_configs').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('enabled', true)).count ?? 0) > 0 : false
  const TABS = [
    { k: 'agent', t: 'Upload with the agent', s: 'The agent reads the file', n: null as number | null, on: canUpload },
    { k: 'manual', t: 'Upload manually', s: 'You choose everything', n: null, on: canUpload },
    { k: 'defaults', t: 'My defaults', s: 'Saved by file name', n: mine.length, on: canUpload },
    { k: 'review', t: 'Needs a person', s: 'Waiting for you', n: attention?.length ?? 0, on: true, warn: true },
    { k: 'sources', t: 'Sources', s: 'Mailbox, SFTP, Drive', n: sources?.length ?? 0, on: true },
    { k: 'recent', t: 'Recent files', s: 'What the agent did', n: recent?.length ?? 0, on: true },
  ].filter(x => x.on)
  const tab = TABS.some(x => x.k === sp.tab) ? sp.tab : TABS[0].k
  const name = (id: string) => sources?.find(s => s.id === id)?.name ?? 'Uploaded from a computer'
  const Item = ({ i, acts }: { i: { id: string; source_id: string; filename: string; status: string; reason: string | null; statement_file_id: string | null; created_at: string }; acts: boolean }) => (
    <tr key={i.id}>
      <td>{i.filename}<br /><small>{name(i.source_id)} · {when(i.created_at)}</small></td>
      <td><span className={(STATUS[i.status] ?? STATUS.new).cls}>{(STATUS[i.status] ?? STATUS.new).label}</span></td>
      <td>{i.reason ?? <span className="muted">—</span>}</td>
      <td className="act">
        {i.statement_file_id && <Link className="btn sm" href={`/o/${slug}/statements/${i.statement_file_id}`}>Open statement</Link>}
        {acts && manage && !i.statement_file_id && i.status !== 'dismissed' && (
          <form action={itemAction.bind(null, slug, i.id)} style={{ display: 'inline' }}>
            <Submit className="btn sm" name="action" value="retry">Retry</Submit>{' '}
            <Submit className="btn sm" name="action" value="dismiss">Dismiss</Submit>
          </form>
        )}
      </td>
    </tr>
  )
  return (
    <main>
      <h1>Import agent</h1>
      {manage && <form action={runAllNow.bind(null, slug)} style={{ float: 'right' }}><Submit className="btn pri">Check all now</Submit></form>}
      <p className="sub">Watches email inboxes, SFTP folders, Google Drive folders and upload addresses for distributor statements. Rules say what each file is; each rule decides how far the agent goes on its own. Anything it is not sure about waits here for a person.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <nav className="tiles" aria-label="Import agent sections">
        {TABS.map(x => (
          <Link key={x.k} href={`/o/${slug}/agent?tab=${x.k}`} className={'tile' + (x.k === tab ? ' on' : '')} aria-current={x.k === tab ? 'page' : undefined}>
            <span className="tile-t">{x.t}{x.n !== null && <span className={'tile-n' + (x.warn && x.n ? ' warn' : '')}>{x.n}</span>}</span>
            <span className="tile-s">{x.s}</span>
          </Link>
        ))}
      </nav>

      {tab === 'agent' && canUpload && (localSource ? <AgentUpload slug={slug} from="agent" part="upload" dists={(dists ?? []) as { id: string; name: string }[]} defaults={mine as UploadDefault[]} sourceId={localSource} canAi={aiOn} /> : <div className="card"><div className="empty">Add a distributor first (Masters → Distributors).</div></div>)}
      {tab === 'defaults' && canUpload && localSource && <AgentUpload slug={slug} from="agent" part="defaults" dists={(dists ?? []) as { id: string; name: string }[]} defaults={mine as UploadDefault[]} sourceId={localSource} canAi={aiOn} />}

      {tab === 'manual' && canUpload && (
        <form className="card" action={uploadStatement.bind(null, slug)}>
          <h2>Upload manually (you choose the distributor and period)</h2>
          {!dists?.length ? <div className="empty">Add a distributor first (Masters → Distributors).</div> : (
            <>
              <div className="row">
                <label className="lbl">Distributor
                  <select className="fld" name="distributor_id" required defaultValue="">
                    <option value="" disabled>Choose…</option>
                    {dists?.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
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


      {tab === 'sources' && (
        <>
      {manage && (
        <details className="add">
          <summary className="btn pri">+ Add source</summary>
          <form className="card" action={createSource.bind(null, slug)}>
            <h2>Add a source</h2>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required maxLength={80} placeholder="e.g. Statements mailbox" /></label>
              <label className="lbl">Kind
                <select className="fld" name="type" defaultValue="imap">
                  {(Object.keys(SOURCE_LABEL) as SourceType[]).filter(t => t !== 'local').map(t => <option key={t} value={t}>{SOURCE_LABEL[t]}</option>)}
                </select>
              </label>
              <Submit className="btn pri auto">Create</Submit>
            </div>
            <p className="sub">You fill in the settings and credentials on the next screen. A new source is switched off until you turn it on.</p>
          </form>
        </details>
      )}

      <div className="card scroll">
        <h2>Sources</h2>
        {!sources?.length ? <div className="empty">No sources yet.{manage ? ' Add one above.' : ''}</div> : (
          <table>
            <thead><tr><th>Source</th><th>Status</th><th>Last run</th><th>Next run</th><th /></tr></thead>
            <tbody>
              {sources.map(s => (
                <tr key={s.id}>
                  <td><Link href={`/o/${slug}/agent/${s.id}`}><b>{s.name}</b></Link><br /><small>{SOURCE_LABEL[s.type as SourceType]}</small></td>
                  <td>
                    <span className={s.enabled ? 'chip green' : 'chip'}>{s.enabled ? 'On' : 'Off'}</span>{' '}
                    {s.last_status && <span className={s.last_status === 'ok' ? 'chip green' : s.last_status === 'failed' ? 'chip red' : 'chip amber'}>{s.last_status}</span>}
                    {s.last_error && <><br /><small>{s.last_error}</small></>}
                  </td>
                  <td>{s.last_run_at ? when(s.last_run_at) : <span className="muted">never</span>}</td>
                  <td>{s.type === 'webhook' ? <span className="muted">on upload</span> : s.enabled ? (s.next_run_at ? when(s.next_run_at) : 'soon') : <span className="muted">—</span>}<br /><small>{s.type === 'webhook' ? '' : `every ${s.interval_minutes} min`}</small></td>
                  <td className="act">
                    {manage && s.type !== 'webhook' && <form action={runNow.bind(null, slug, s.id)} style={{ display: 'inline' }}><input type="hidden" name="from" value="list" /><Submit className="btn sm">Run now</Submit></form>}{' '}
                    {manage && <form action={setSourceEnabled.bind(null, slug, s.id)} style={{ display: 'inline' }}><input type="hidden" name="from" value="list" /><input type="hidden" name="enabled" value={String(!s.enabled)} /><Submit className="btn sm">{s.enabled ? 'Switch off' : 'Switch on'}</Submit></form>}{' '}
                    <Link className="btn sm" href={`/o/${slug}/agent/${s.id}`}>Open</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

        </>
      )}

      {tab === 'review' && (
        <>
      <div className="card scroll">
        <h2>Needs a person{attention?.length ? ` (${attention.length})` : ''}</h2>
        {!attention?.length ? <div className="empty">Nothing is waiting.</div> : (
          <table><thead><tr><th>File</th><th>Status</th><th>Why</th><th /></tr></thead><tbody>{attention.map(i => <Item key={i.id} i={i} acts />)}</tbody></table>
        )}
      </div>
        </>
      )}

      {tab === 'recent' && (
        <>
      <div className="card scroll">
        <h2>Recent files</h2>
        {!recent?.length ? <div className="empty">The agent has not seen any files yet.</div> : (
          <table><thead><tr><th>File</th><th>Status</th><th>Note</th><th /></tr></thead><tbody>{recent.map(i => <Item key={i.id} i={i} acts={false} />)}</tbody></table>
        )}
      </div>
        </>
      )}
    </main>
  )
}
