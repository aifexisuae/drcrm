import Link from 'next/link'
import { ReasonNote } from '@/components/ReasonNote'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { when } from '@/lib/format'
import { SOURCE_LABEL, type SourceType } from '@/lib/agent/rules'
import { createSource, runNow, runAllNow, setSourceEnabled, setAutoRun, itemAction, setUploadAi } from './actions'
import { Submit } from '@/components/Submit'
import { AgentUpload } from '@/components/AgentUpload'
import { ImportGuide } from '@/components/ImportGuide'
import { uploadStatement } from '../statements/actions'
import { ensureLocalSource } from '@/lib/agent/run'
import { supabaseAdmin } from '@/lib/supabase/admin'
import type { UploadDefault } from '@/lib/agent/glob'
import { autoRunClock, AUTO_TZ, nextAutoRun } from '@/lib/agent/schedule'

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
  const aiHelp = localSource ? ((await supabaseAdmin().from('agent_sources').select('config').eq('id', localSource).maybeSingle()).data?.config as { ai_help?: boolean } | null)?.ai_help !== false : true
  const aiOn = canUpload ? ((await ctx.sb.from('ai_model_configs').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('enabled', true)).count ?? 0) > 0 : false
  const { data: orgRow } = await ctx.sb.from('organizations').select('agent_auto').eq('id', ctx.org.id).maybeSingle()
  const auto = orgRow?.agent_auto !== false
  const polled = (sources ?? []).filter(x => x.type !== 'webhook')
  const anyOn = polled.some(x => x.enabled)
  const last = [...polled].filter(x => x.last_run_at).sort((a, b) => Date.parse(b.last_run_at as string) - Date.parse(a.last_run_at as string))[0]
  const needs = attention?.length ?? 0
  const startUpload = canUpload && sp.start === 'upload'
  const showGuide = sp.guide !== '0' && (sp.guide === '1' || !(recent ?? []).length)
  const setup = ['sources', 'defaults', 'manual', 'uploads'].includes(sp.setup) ? sp.setup : ''
  const show = sp.show === 'needs' ? 'needs' : 'all'
  const rows = show === 'needs' ? attention : recent
  const SETUP = [
    { k: 'sources', t: 'Mailboxes and rules', s: 'Where the agent looks, and what each file is', n: sources?.length ?? 0 as number | null, on: true },
    { k: 'uploads', t: 'Upload settings', s: 'Whether the AI helps with uploaded files', n: null as number | null, on: manage && canUpload },
    { k: 'defaults', t: 'My defaults', s: 'Saved choices for uploads', n: mine.length as number | null, on: canUpload },
    { k: 'manual', t: 'Manual upload', s: 'You choose everything yourself', n: null as number | null, on: canUpload },
  ].filter(x => x.on)
  const name = (id: string) => sources?.find(s => s.id === id)?.name ?? 'Uploaded from a computer'
  const Item = ({ i, acts }: { i: { id: string; source_id: string; filename: string; status: string; reason: string | null; statement_file_id: string | null; created_at: string }; acts: boolean }) => (
    <tr key={i.id}>
      <td>{i.statement_file_id ? <Link href={`/o/${slug}/statements/${i.statement_file_id}`}>{i.filename}</Link> : i.filename}<br /><small>{name(i.source_id)} · {when(i.created_at)}</small></td>
      <td><span className={(STATUS[i.status] ?? STATUS.new).cls}>{(STATUS[i.status] ?? STATUS.new).label}</span></td>
      <td><ReasonNote reason={i.reason} /></td>
      <td className="act">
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
      <p className="sub">One agent reads distributor statements. You can start it three ways. The results below are the same each time.</p>
      {showGuide
        ? <ImportGuide slug={slug} dists={(dists ?? []) as { id: string; name: string }[]} sourceId={localSource} canUpload={canUpload && !!localSource} canManage={manage} hasMailbox={(sources ?? []).length > 0} autoOn={auto} closeHref={`/o/${slug}/agent?guide=0`} />
        : <p><Link className="btn sm" href={`/o/${slug}/agent?guide=1`}>Guide me through it</Link></p>}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="ways">
        <section className="way">
          <div className="way-n">Way 1</div>
          <h2>Automatic</h2>
          <p className="way-d">Checks your mailbox by itself, every day at {autoRunClock()} ({AUTO_TZ.split('/')[1]} time).</p>
          <p className="way-st"><span className={auto ? 'chip green' : 'chip'}>{auto ? 'On' : 'Off'}</span></p>
          {manage && (
            <form action={setAutoRun.bind(null, slug)}>
              <input type="hidden" name="enabled" value={String(!auto)} />
              <Submit className="btn">{auto ? 'Switch off' : 'Switch on'}</Submit>
            </form>
          )}
          <p className="way-f">{!auto ? 'Off. Nothing runs by itself.' : !anyOn ? 'No mailbox is switched on yet. See Mailboxes and rules.' : `Next run ${when(nextAutoRun().toISOString())}.`}</p>
        </section>
        <section className="way">
          <div className="way-n">Way 2</div>
          <h2>Run now</h2>
          <p className="way-d">Checks the mailbox right away using your rules, whenever you want. The same as the automatic run, on demand.</p>
          {manage ? <form action={runAllNow.bind(null, slug)}><Submit className="btn pri">Run now</Submit></form> : <p className="muted">Ask an administrator to run it.</p>}
          <p className="way-f">{last ? `Last run ${when(last.last_run_at as string)}${last.last_status ? ', ' + last.last_status : ''}.` : 'It has not run yet.'}</p>
        </section>
        {canUpload && (
          <section className="way">
            <div className="way-n">Way 3</div>
            <h2>Upload a file</h2>
            <p className="way-d">Pick a file from this computer. The agent reads the distributor and the period for you.</p>
            <Link className={'btn' + (startUpload ? '' : ' pri')} href={startUpload ? `/o/${slug}/agent` : `/o/${slug}/agent?start=upload`}>{startUpload ? 'Close' : 'Choose file'}</Link>
            <p className="way-f">Prefer to choose everything yourself? Use Manual upload under Setup.</p>
          </section>
        )}
      </div>

      {startUpload && (localSource
        ? <AgentUpload slug={slug} from="agent" part="upload" dists={(dists ?? []) as { id: string; name: string }[]} defaults={mine as UploadDefault[]} sourceId={localSource} canAi={aiOn} />
        : <div className="card"><div className="empty">Add a distributor first (Masters → Distributors).</div></div>)}

      <div className="card scroll">
        <div className="seg-head">
          <h2>What the agent did</h2>
          <div className="seg" role="group" aria-label="Filter">
            <Link className={show === 'all' ? 'on' : ''} href={`/o/${slug}/agent`}>All</Link>
            <Link className={(show === 'needs' ? 'on ' : '') + (needs ? 'warn' : '')} href={`/o/${slug}/agent?show=needs`}>Needs you{needs ? ` ${needs}` : ''}</Link>
          </div>
        </div>
        {!rows?.length ? <div className="empty">{show === 'needs' ? 'Nothing is waiting for you.' : 'The agent has not seen any files yet.'}</div> : (
          <table><thead><tr><th>File</th><th>Status</th><th>Note</th><th /></tr></thead><tbody>{rows.map(i => <Item key={i.id} i={i} acts={['needs_review', 'failed', 'skipped'].includes(i.status)} />)}</tbody></table>
        )}
      </div>

      <div className="setup">
        <h2>Setup <span className="muted">(rarely needed)</span></h2>
        <nav className="tiles" aria-label="Setup">
          {SETUP.map(x => (
            <Link key={x.k} href={setup === x.k ? `/o/${slug}/agent` : `/o/${slug}/agent?setup=${x.k}`} className={'tile' + (x.k === setup ? ' on' : '')} aria-current={x.k === setup ? 'page' : undefined}>
              <span className="tile-t">{x.t}{x.n !== null && <span className="tile-n">{x.n}</span>}</span>
              <span className="tile-s">{x.s}</span>
            </Link>
          ))}
        </nav>
      </div>

      {setup === 'uploads' && manage && canUpload && (
        <div className="card">
          <h2>Upload settings</h2>
          <p className="sub">Files uploaded from a computer always read the distributor from the file, and the agent stores, reads and extracts them. Here you decide whether the AI may help when the direct reader cannot prove a PDF or the file’s own text does not name the distributor.</p>
          <form action={setUploadAi.bind(null, slug)}>
            <label className="lbl" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="ai_help" defaultChecked={aiHelp} /> Let the AI help with uploaded files{aiOn ? '' : ' (no AI model is set up yet, so it has no effect)'}</label>
            <div className="row" style={{ marginTop: 12 }}><button className="btn pri auto" type="submit">Save</button></div>
          </form>
        </div>
      )}

      {setup === 'defaults' && canUpload && localSource && <AgentUpload slug={slug} from="agent" part="defaults" dists={(dists ?? []) as { id: string; name: string }[]} defaults={mine as UploadDefault[]} sourceId={localSource} canAi={aiOn} />}

      {setup === 'manual' && canUpload && (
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
                  <select className="fld" name="kind" defaultValue="stock_sale">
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

      {setup === 'sources' && (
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
                  <td>{s.type === 'webhook' ? <span className="muted">on upload</span> : s.enabled ? (s.next_run_at ? when(s.next_run_at) : 'soon') : <span className="muted">—</span>}</td>
                  <td className="act">
                    {manage && s.type !== 'webhook' && <form action={runNow.bind(null, slug, s.id)} style={{ display: 'inline' }}><input type="hidden" name="from" value="list" /><Submit className="btn sm">Run now</Submit></form>}{' '}
                    {manage && <form action={setSourceEnabled.bind(null, slug, s.id)} style={{ display: 'inline' }}><input type="hidden" name="from" value="list" /><input type="hidden" name="enabled" value={String(!s.enabled)} /><Submit className="btn sm">{s.enabled ? 'Switch off' : 'Switch on'}</Submit></form>}{' '}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}
    </main>
  )
}
