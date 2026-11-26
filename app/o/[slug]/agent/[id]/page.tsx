import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { when } from '@/lib/format'
import { decryptSecret } from '@/lib/crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { SOURCE_LABEL, type SourceType } from '@/lib/agent/rules'
import { saveSource, saveSecret, newUploadAddress, setSourceEnabled, deleteSource, runNow, clearAndRerun, testConnection, saveRule, setRuleEnabled, deleteRule } from '../actions'
import { Submit } from '@/components/Submit'
import { CloseDetails } from '@/components/CloseDetails'
import { AgentLive } from '@/components/AgentLive'

export const maxDuration = 300

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rule = Record<string, any>
type Dist = { id: string; name: string }

const PERIOD: Record<string, string> = {
  previous_month: 'The month before the file arrived',
  current_month: 'The month the file arrived',
  from_received_month: 'The month the file arrived (same as above, named for clarity)',
  from_filename: 'A month named in the file name (2026-10, Oct-26 …)',
  from_content: 'The period printed inside the file (From – To)',
}
const AUTONOMY: Record<string, string> = {
  stage: 'Only fetch and store it. A person reads and extracts.',
  read: 'Fetch it and read a PDF into rows. A person checks and extracts.',
  extract: 'Do everything when every check passes. Anything doubtful waits for a person.',
}

function RuleForm({ slug, sourceId, dists, rule }: { slug: string; sourceId: string; dists: Dist[]; rule?: Rule }) {
  return (
    <form action={saveRule.bind(null, slug, sourceId)}>
      {rule && <input type="hidden" name="id" value={rule.id} />}
      <div className="row">
        <label className="lbl">Rule name<input className="fld" name="name" required maxLength={80} defaultValue={rule?.name ?? ''} placeholder="e.g. RSM monthly stock and sale" /></label>
        <label className="lbl">Order (lowest first)<input className="fld" name="priority" type="number" min={1} max={9999} defaultValue={rule?.priority ?? 100} /></label>
      </div>
      <p className="sub" style={{ marginTop: 10 }}><b>Which files.</b> Leave a box empty to match anything. Use * as a wildcard and | between alternatives, for example <span className="mono">*stock*sale*|*companywise*</span>.</p>
      <div className="row">
        <label className="lbl">Sender contains<input className="fld" name="match_sender" defaultValue={rule?.match_sender ?? ''} placeholder="rsm*@distributor.com" /></label>
        <label className="lbl">Subject contains<input className="fld" name="match_subject" defaultValue={rule?.match_subject ?? ''} /></label>
        <label className="lbl">File name matches<input className="fld" name="match_filename" defaultValue={rule?.match_filename ?? ''} placeholder="*stock*sale*.pdf" /></label>
        <label className="lbl">Folder contains<input className="fld" name="match_folder" defaultValue={rule?.match_folder ?? ''} /></label>
      </div>
      <p className="sub" style={{ marginTop: 10 }}><b>What they are.</b></p>
      <div className="row">
        <label className="lbl">Distributor
          <select className="fld" name="distributor_id" defaultValue={rule?.distributor_id ?? ''}>
            <option value="">Detect from the file (recommended)</option>
            {dists.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label className="lbl">Statement type
          <select className="fld" name="kind" defaultValue={rule?.kind ?? 'invoice'}>
            <option value="invoice">Invoices and credit notes</option>
            <option value="stock_sale">Stock and sale (product-wise)</option>
          </select>
        </label>
        <label className="lbl">Value for stock and sale
          <select className="fld" name="value_basis" defaultValue={rule?.value_basis ?? 'ptr'}>
            <option value="ptr">PTR × sale qty</option>
            <option value="nrv">NRV × sale qty</option>
            <option value="statement">Value printed on the statement</option>
          </select>
        </label>
        <label className="lbl">Statement period
          <select className="fld" name="period_mode" defaultValue={rule?.period_mode ?? 'previous_month'}>
            {Object.entries(PERIOD).filter(([k]) => k !== 'from_received_month').map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      <p className="sub" style={{ marginTop: 10 }}><b>How far the agent goes.</b></p>
      <div className="row">
        <label className="lbl">Autonomy
          <select className="fld" name="autonomy" defaultValue={rule?.autonomy ?? 'stage'}>
            {Object.entries(AUTONOMY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="lbl">May the AI read a PDF the direct reader cannot prove?
          <select className="fld" name="allow_ai" defaultValue={rule?.allow_ai ? 'on' : 'off'}>
            <option value="off">No</option>
            <option value="on">Yes (the result always waits for a person)</option>
          </select>
        </label>
        <Submit className="btn pri auto">{rule ? 'Save rule' : 'Add rule'}</Submit>
      </div>
    </form>
  )
}

export default async function Source({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/agent/${id}`)
  requirePerm(ctx, 'agent.view')
  const manage = can(ctx, 'agent.manage')
  const { data: s } = await ctx.sb.from('agent_sources').select('*').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!s) notFound()
  const type = s.type as SourceType
  const cfg = (s.config ?? {}) as Record<string, any>
  const [{ data: rules }, { data: runs }, { data: dists }, { data: items }] = await Promise.all([
    ctx.sb.from('agent_rules').select('*').eq('org_id', ctx.org.id).eq('source_id', id).order('priority'),
    ctx.sb.from('agent_runs').select('id,trigger,started_at,finished_at,status,found,staged,extracted,needs_review,duplicates,skipped,failed,error').eq('org_id', ctx.org.id).eq('source_id', id).order('started_at', { ascending: false }).limit(10),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('agent_items').select('id,filename,status,reason,created_at').eq('org_id', ctx.org.id).eq('source_id', id).order('created_at', { ascending: false }).limit(15),
  ])

  // Credentials are never shown. The upload address of a webhook source is shown to managers only, because it is itself the credential.
  let credsSet = false, uploadUrl = ''
  if (manage) {
    const { data: sec } = await supabaseAdmin().from('agent_source_secrets').select('secret_encrypted').eq('source_id', id).maybeSingle()
    credsSet = !!sec?.secret_encrypted
    if (type === 'webhook' && sec?.secret_encrypted) {
      try { uploadUrl = `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}/api/agent/webhook/${JSON.parse(decryptSecret(sec.secret_encrypted)).webhook_token}` } catch { uploadUrl = '' }
    }
  }
  const dl = (dists ?? []) as Dist[]
  const distName = (did: string | null) => (did ? dl.find(d => d.id === did)?.name ?? '—' : 'Detected from each file')

  return (
    <main>
      <p><Link href={`/o/${slug}/agent`}>← Import agent</Link></p>
      <h1>{s.name}</h1>
      <p className="sub">{SOURCE_LABEL[type]} · <span className={s.enabled ? 'chip green' : 'chip'}>{s.enabled ? 'On' : 'Off'}</span>{s.last_run_at ? ` · last run ${when(s.last_run_at)} (${s.last_status})` : ''}</p>
      {s.last_error && <div className="flash error">{s.last_error}</div>}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      {manage && (
        <div className="card">
          <div className="row">
            <form action={setSourceEnabled.bind(null, slug, id)}><input type="hidden" name="enabled" value={String(!s.enabled)} /><Submit className="btn pri">{s.enabled ? 'Switch off' : 'Switch on'}</Submit></form>
            {type !== 'webhook' && <form action={runNow.bind(null, slug, id)}><input type="hidden" name="from" value="source" /><Submit className="btn">Run now</Submit></form>}
            {type !== 'webhook' && <form action={clearAndRerun.bind(null, slug, id)}><Submit className="btn" title="Forgets everything this source imported, then reads it again. Your master data is not touched.">Clear data &amp; run again</Submit></form>}
            {type !== 'webhook' && <form action={testConnection.bind(null, slug, id)}><Submit className="btn">Test connection</Submit></form>}
          </div>
        </div>
      )}

      <div className="card">
        <h2>Settings</h2>
        <form action={saveSource.bind(null, slug, id)}>
          <fieldset disabled={!manage} style={{ border: 0, padding: 0, margin: 0 }}>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required maxLength={80} defaultValue={s.name} /></label>
              {type !== 'webhook' && <label className="lbl">Check every (minutes)<input className="fld" name="interval_minutes" type="number" min={5} max={1440} defaultValue={s.interval_minutes} /></label>}
              <label className="lbl">Files per run<input className="fld" name="max_files_per_run" type="number" min={1} max={50} defaultValue={s.max_files_per_run} /></label>
              <label className="lbl">If no rule matches, let the AI suggest
                <select className="fld" name="ai_fallback" defaultValue={s.ai_fallback ? 'on' : 'off'}><option value="off">No, leave it for a person</option><option value="on">Yes (distributor and type only; always staged for review)</option></select>
              </label>
            </div>
            {type === 'imap' && (
              <div className="row" style={{ marginTop: 14 }}>
                <label className="lbl">Mail server<input className="fld" name="host" defaultValue={cfg.host ?? ''} placeholder="imap.gmail.com" /></label>
                <label className="lbl">Port<input className="fld" name="port" type="number" defaultValue={cfg.port ?? 993} /></label>
                <label className="lbl">User name<input className="fld" name="user" defaultValue={cfg.user ?? ''} placeholder="statements@yourdomain.com" /></label>
                <label className="lbl">Mailbox folder<input className="fld" name="mailbox" defaultValue={cfg.mailbox ?? 'INBOX'} /></label>
                <label className="lbl">Look back (days)<input className="fld" name="lookback_days" type="number" min={1} max={60} defaultValue={cfg.lookback_days ?? 14} /></label>
                <label className="lbl" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="today_only" defaultChecked={cfg.today_only !== false} /> Only mail received today (ignores “look back”)</label>
                <label className="lbl">Time zone for “today”<input className="fld" name="timezone" defaultValue={cfg.timezone ?? 'Asia/Dubai'} placeholder="Asia/Dubai" /></label>
                <label className="lbl">Encrypted connection<select className="fld" name="secure" defaultValue={cfg.secure === false ? 'off' : 'on'}><option value="on">Yes (recommended)</option><option value="off">No</option></select></label>
                <label className="lbl">Mark emails as read when handled<select className="fld" name="mark_seen" defaultValue={cfg.mark_seen ? 'on' : 'off'}><option value="off">No</option><option value="on">Yes</option></select></label>
              </div>
            )}
            {type === 'sftp' && (
              <div className="row" style={{ marginTop: 14 }}>
                <label className="lbl">Server<input className="fld" name="host" defaultValue={cfg.host ?? ''} /></label>
                <label className="lbl">Port<input className="fld" name="port" type="number" defaultValue={cfg.port ?? 22} /></label>
                <label className="lbl">User name<input className="fld" name="user" defaultValue={cfg.user ?? ''} /></label>
                <label className="lbl">Folder<input className="fld" name="directory" defaultValue={cfg.directory ?? '/'} /></label>
                <label className="lbl">Include sub-folders<select className="fld" name="recursive" defaultValue={cfg.recursive ? 'on' : 'off'}><option value="off">No</option><option value="on">Yes</option></select></label>
              </div>
            )}
            {type === 'gdrive' && (
              <div className="row" style={{ marginTop: 14 }}>
                <label className="lbl">Drive folder ID<input className="fld" name="folder_id" defaultValue={cfg.folder_id ?? ''} placeholder="the last part of the folder’s web address" /></label>
              </div>
            )}
            {(type === 'imap' || type === 'sftp') && (
              <div className="row" style={{ marginTop: 14 }}>
                <label className="lbl">After a file is read, move it to{type === 'imap' ? ' mailbox folder' : ' folder'}<input className="fld" name="move_processed" defaultValue={cfg.move_processed ?? ''} placeholder={type === 'imap' ? 'Processed' : '/processed'} /></label>
                <label className="lbl">If it needs review, move it to<input className="fld" name="move_review" defaultValue={cfg.move_review ?? ''} placeholder={type === 'imap' ? 'Needs review' : '/review'} /></label>
                {type === 'sftp' && <label className="lbl" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" name="month_folders" defaultChecked={!!cfg.month_folders} /> Sort moved files into month folders (2026-10)</label>}
                <p className="sub" style={{ flexBasis: '100%', margin: 0 }}>Leave blank to keep files where they are. A file is moved only after the app holds a copy, a failed move never undoes the import, and a file the agent could not store stays put so it can be retried.{type === 'sftp' ? ' The SFTP user needs permission to create folders and rename files.' : ''}</p>
              </div>
            )}
            {manage && <div className="row" style={{ marginTop: 14 }}><Submit className="btn pri auto">Save settings</Submit></div>}
          </fieldset>
        </form>
      </div>

      {type !== 'webhook' && manage && (
        <div className="card">
          <h2>Credentials {credsSet ? <span className="chip green">saved</span> : <span className="chip amber">not set</span>}</h2>
          <p className="sub">Encrypted when saved and never shown again. Leave a box empty to keep what is stored.
            {type === 'imap' && ' For Gmail or Microsoft 365 use an app password created for this purpose, not the account’s own password.'}
            {type === 'gdrive' && ' Create a service account in Google Cloud, share the Drive folder with its e-mail address (view only), and paste the whole key file here.'}</p>
          <form action={saveSecret.bind(null, slug, id)}>
            <div className="row">
              {(type === 'imap' || type === 'sftp') && <label className="lbl">Password<input className="fld" name="password" type="password" autoComplete="new-password" /></label>}
              {type === 'sftp' && <label className="lbl">Or private key<textarea className="fld" name="private_key" rows={3} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" /></label>}
              {type === 'sftp' && <label className="lbl">Key passphrase<input className="fld" name="passphrase" type="password" autoComplete="new-password" /></label>}
              {type === 'gdrive' && <label className="lbl">Service account key (JSON)<textarea className="fld" name="service_account_json" rows={4} /></label>}
              <Submit className="btn pri auto">Save credentials</Submit>
            </div>
          </form>
        </div>
      )}

      {type === 'webhook' && manage && (
        <div className="card">
          <h2>Upload address</h2>
          <p className="sub">Anything that can send an HTTP request (a distributor’s system, a script, an automation tool) can post a file here. The address itself is the password: keep it private, and create a new one if it leaks.</p>
          {uploadUrl ? <p><input className="fld mono" readOnly value={uploadUrl} /></p> : <p className="muted">No address yet.</p>}
          <pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{`curl -X POST "${uploadUrl || '<address>'}" \\\n  -F "file=@statement.pdf" -F "sender=distributor@example.com" -F "subject=October stock and sale"`}</pre>
          <form action={newUploadAddress.bind(null, slug, id)}><Submit className="btn">{uploadUrl ? 'Create a new address (the old one stops working)' : 'Create address'}</Submit></form>
        </div>
      )}

      <div className="card scroll">
        <h2>Rules</h2>
        <p className="sub">The first rule (lowest order) whose boxes all match decides what a file is. A file that matches no rule waits in the inbox{s.ai_fallback ? ', unless the AI can place it' : ''}.</p>
        {!rules?.length ? <div className="empty">No rules yet. Without a rule the agent only lists what it finds.</div> : (
          <table>
            <thead><tr><th>Order</th><th>Rule</th><th>Matches</th><th>Becomes</th><th>Agent goes as far as</th>{manage && <th />}</tr></thead>
            <tbody>
              {rules.map((r: Rule) => (
                <tr key={r.id}>
                  <td>{r.priority}</td>
                  <td><b>{r.name}</b>{!r.enabled && <> <span className="chip">off</span></>}</td>
                  <td><small>{[r.match_sender && `sender ${r.match_sender}`, r.match_subject && `subject ${r.match_subject}`, r.match_filename && `file ${r.match_filename}`, r.match_folder && `folder ${r.match_folder}`].filter(Boolean).join(' · ') || 'anything'}</small></td>
                  <td>{distName(r.distributor_id)}<br /><small>{r.kind === 'stock_sale' ? `Stock and sale · ${r.value_basis}` : 'Invoices'} · {PERIOD[r.period_mode]}</small></td>
                  <td>{r.autonomy === 'stage' ? 'Store' : r.autonomy === 'read' ? 'Read' : 'Extract'}{r.allow_ai ? <small> · AI allowed</small> : null}</td>
                  {manage && (
                    <td className="act">
                      <details className="edit">
                        <summary className="btn sm">Edit</summary>
                        <div className="pane wide">
                          <div className="panehead"><h2>Edit rule: {r.name}</h2><CloseDetails /></div>
                          <RuleForm slug={slug} sourceId={id} dists={dl} rule={r} />
                          <div className="panefoot">
                            <form action={setRuleEnabled.bind(null, slug, id, r.id)}><input type="hidden" name="enabled" value={String(!r.enabled)} /><Submit className="btn sm">{r.enabled ? 'Switch rule off' : 'Switch rule on'}</Submit></form>
                            <form action={deleteRule.bind(null, slug, id, r.id)}><Submit className="btn sm">Delete rule</Submit></form>
                          </div>
                        </div>
                      </details>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {manage && (
          <details className="add" style={{ marginTop: 14 }}>
            <summary className="btn pri">+ Add rule</summary>
            <div className="card"><h2>Add a rule</h2><RuleForm slug={slug} sourceId={id} dists={dl} /></div>
          </details>
        )}
      </div>

      <div className="card">
        <h2>Live process view</h2>
        <p className="sub">Each stage lights up as the agent handles a file, from the time it arrives until the result. Open this page during a run, an upload or Run now to watch it. Older files can be replayed from the list.</p>
        <AgentLive sourceId={id} />
      </div>

      <div className="card scroll">
        <h2>Recent runs</h2>
        {!runs?.length ? <div className="empty">No runs yet.</div> : (
          <table>
            <thead><tr><th>Started</th><th>How</th><th>Result</th><th>Found</th><th>Staged</th><th>Extracted</th><th>Review</th><th>Had</th><th>No rule</th><th>Failed</th></tr></thead>
            <tbody>{runs.map(r => (
              <tr key={r.id}>
                <td>{when(r.started_at)}</td><td>{r.trigger}</td>
                <td><span className={r.status === 'ok' ? 'chip green' : r.status === 'failed' ? 'chip red' : r.status === 'running' ? 'chip blue' : 'chip amber'}>{r.status}</span>{r.error ? <><br /><small>{r.error}</small></> : null}</td>
                <td>{r.found}</td><td>{r.staged}</td><td>{r.extracted}</td><td>{r.needs_review}</td><td>{r.duplicates}</td><td>{r.skipped}</td><td>{r.failed}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>

      <div className="card scroll">
        <h2>Latest files from this source</h2>
        {!items?.length ? <div className="empty">None yet.</div> : (
          <table><thead><tr><th>File</th><th>Status</th><th>Note</th></tr></thead><tbody>{items.map(i => <tr key={i.id}><td>{i.filename}<br /><small>{when(i.created_at)}</small></td><td>{i.status}</td><td>{i.reason ?? '—'}</td></tr>)}</tbody></table>
        )}
      </div>

      {manage && (
        <div className="card">
          <h2>Delete this source</h2>
          <p className="sub">Stops watching it and removes its rules and run history. Statements it already imported are kept.</p>
          <form action={deleteSource.bind(null, slug, id)}><Submit className="btn">Delete source</Submit></form>
        </div>
      )}
    </main>
  )
}
