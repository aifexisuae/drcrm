import { pageAllWaves } from '@/lib/parallel'
import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { chipClass } from '@/lib/format'
import { proposeCommitment, approveCommitment, approveAllCommitments, withdrawCommitment, openCommitmentDocument } from './actions'
import { Submit } from '@/components/Submit'
import { loadSettings, maySelfApprove } from '@/lib/workflow'
import { LocalTime } from '@/components/LocalTime'
import { CommitmentPicker } from '@/components/CommitmentPicker'

export const maxDuration = 300

type Ver = { id: string; doctor_id: string; percentage: number | string; version: number; status: string; note: string | null; document_path: string | null; created_by: string | null; approved_by: string | null; approved_at: string | null; created_at: string }
const pc = (v: number | string) => `${Number(v)}%`

export default async function Commitments({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/commitments`)
  requirePerm(ctx, 'commitments.view')
  const manage = can(ctx, 'commitments.manage')
  const approve = can(ctx, 'commitments.approve')
  const sp = await searchParams
  const sel = /^[0-9a-f-]{36}$/i.test(sp.doctor ?? '') ? sp.doctor : ''
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const COLS = 'id,doctor_id,percentage,version,status,note,document_path,created_by,approved_by,approved_at,created_at'
  const wf = (await loadSettings(ctx.sb, ctx.org.id)).commitment
  const selfOk = maySelfApprove(wf)   // approval switched off, or the maker may approve their own
  const [{ data: rows, count }, { data: docs }, { data: rule }, team, { count: ready }, hist] = await Promise.all([
    // The list shows each doctor's current commitment and any change waiting for approval; earlier versions are in the history panel.
    ctx.sb.from('commitments').select(COLS, { count: 'exact' }).eq('org_id', ctx.org.id).neq('status', 'superseded').order('created_at', { ascending: false }).order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    pageAllWaves<any>((a, b) => ctx.sb.from('doctors').select('id,code,name').eq('org_id', ctx.org.id).eq('active', true).order('name').order('id').range(a, b)).then(data => ({ data })),
    ctx.sb.from('rule_versions').select('business_base,taxes_included,credit_notes_deducted').eq('org_id', ctx.org.id).eq('status', 'active').maybeSingle(),
    people(ctx),
    (selfOk ? ctx.sb.from('commitments').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'pending') : ctx.sb.from('commitments').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'pending').neq('created_by', ctx.user.id)),
    sel ? ctx.sb.from('commitments').select(COLS).eq('org_id', ctx.org.id).eq('doctor_id', sel).order('version', { ascending: false }) : Promise.resolve({ data: null }),
  ])
  const total = count ?? rows?.length ?? 0, pages = Math.max(1, Math.ceil(total / PAGE))
  const docOf = (id: string) => docs?.find(x => x.id === id)
  const docName = (id: string) => { const d = docOf(id); return d ? `${d.name} (${d.code})` : id.slice(0, 8) }
  const versions = (hist.data ?? []) as Ver[]
  const current = versions.find(v => v.status === 'approved')
  const pending = versions.find(v => v.status === 'pending')
  const latest = versions[0]
  const seld = sel ? docOf(sel) : undefined
  const prevOf = (v: Ver) => versions.find(x => x.version === v.version - 1)
  const act = (id: string) => (
    <>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="doctor" value={sel} />
    </>
  )
  return (
    <main>
      <h1>Commitments</h1>
      <p className="sub">The agreed percentage for each doctor. It stays in force until it is changed. Every change is a new version and the full history is kept.{wf.enabled ? ' A change takes effect once it has been approved.' : ' Approval is switched off for commitments, so a change takes effect as soon as it is saved.'}</p>
      {rule && <p className="sub">Business base for calculations: <b>{rule.business_base}</b> sales{rule.credit_notes_deducted ? ', credit notes deducted' : ''}{rule.taxes_included ? ', taxes included' : ', taxes excluded'}.</p>}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="cm-grid">
        <div className="cm-main">
          {manage && (
            <form className="card" action={proposeCommitment.bind(null, slug)} key={sel}>
              <h2>Change a commitment</h2>
              <input type="hidden" name="doctor_id" value={sel} />
              <div className="cm-form">
                <label className="lbl">Doctor, by name or code
                  <CommitmentPicker slug={slug} selected={sel} options={(docs ?? []).map(d => ({ value: d.id, label: `${d.name} (${d.code})` }))} />
                </label>
                <label className="lbl">Percentage (%)<input className="fld" name="percentage" type="number" step="0.001" min="0.001" max="100" required disabled={!sel || !!pending} defaultValue={current ? Number(current.percentage) : undefined} placeholder="—" /></label>
                <Submit className="btn pri auto" disabled={!sel || !!pending}>Save change</Submit>
              </div>
              <p className="sub" style={{ margin: '10px 0 0' }}>
                {!sel ? 'Pick a doctor to see the current percentage.'
                  : pending ? <>A change to <b>{pc(pending.percentage)}</b> is already waiting for approval. Approve or withdraw it before proposing another.</>
                  : current ? <>Current percentage is <b>{pc(current.percentage)}</b>. Type the new percentage and save.</>
                  : 'This doctor has no commitment yet. Enter the percentage and save.'}
              </p>
              {sel && !pending && (
                <details style={{ marginTop: 10 }}>
                  <summary className="sub" style={{ cursor: 'pointer' }}>Add a note or a supporting document</summary>
                  <div className="row" style={{ marginTop: 10 }}>
                    <label className="lbl">Note<input className="fld" name="note" placeholder="reference to the agreement, optional" /></label>
                    <label className="lbl">Supporting document<input className="fld" type="file" name="document" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xlsx,.csv,.txt" /></label>
                  </div>
                </details>
              )}
            </form>
          )}
          {approve && (() => { const n = ready ?? 0; return n > 0 && (
            <form className="card" action={approveAllCommitments.bind(null, slug)}>
              <div className="row"><p style={{ margin: 0 }}><b>{n}</b> pending change{n === 1 ? '' : 's'}{selfOk ? '' : ' proposed by others'} {n === 1 ? 'is' : 'are'} ready to approve.</p><Submit className="btn pri auto">Approve all {n}</Submit></div>
            </form>) })()}
          <div className="card scroll">
            <h2>All doctors</h2>
            {!rows?.length ? <div className="empty">No commitments yet.</div> : (
              <table>
                <thead><tr><th>Doctor</th><th>%</th><th>Last changed</th><th>Status</th></tr></thead>
                <tbody>
                  {rows.map(c => (
                    <tr key={c.id} className={c.doctor_id === sel ? 'cm-on' : undefined}>
                      <td><Link href={`/o/${slug}/commitments?doctor=${c.doctor_id}`} scroll={false}>{docName(c.doctor_id)}</Link></td>
                      <td>{Number(c.percentage)}%</td>
                      <td><LocalTime ts={c.created_at} /></td>
                      <td><span className={chipClass(c.status)}>{c.status === 'pending' ? 'awaiting approval' : 'in force'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} {total === 1 ? 'row' : 'rows'} {page > 0 && <Link href={`/o/${slug}/commitments?page=${page}`}>← Newer</Link>} {page + 1 < pages && <Link href={`/o/${slug}/commitments?page=${page + 2}`}>Older →</Link>}</p>}
          </div>
        </div>

        <aside className="card cm-panel" aria-label="Commitment history">
          {!sel ? (
            <><h2>History</h2><p className="sub" style={{ margin: 0 }}>Choose a doctor to see the current percentage, when it last changed and every earlier version.</p></>
          ) : !versions.length ? (
            <><h2>{seld ? `${seld.name} (${seld.code})` : 'Doctor'}</h2><p className="sub" style={{ margin: 0 }}>No commitment has been proposed for this doctor yet.</p></>
          ) : (
            <>
              <div className="cm-who"><h2>{seld?.name ?? 'Doctor'}</h2><span className="mono">{seld?.code}</span></div>
              <div className="cm-big">{current ? pc(current.percentage) : '—'}</div>
              <p className="sub" style={{ margin: 0 }}>Current commitment{pending ? `, change to ${pc(pending.percentage)} awaiting approval` : ''}</p>
              <dl className="cm-facts">
                <dt>Last updated</dt><dd><LocalTime ts={latest.created_at} /></dd>
                <dt>Updated by</dt><dd>{nameOf(team, latest.created_by)}</dd>
                <dt>In force since</dt><dd>{current?.approved_at ? <LocalTime ts={current.approved_at} /> : '—'}</dd>
                <dt>Versions</dt><dd>{versions.length}</dd>
              </dl>
              <h2 style={{ marginTop: 18 }}>History</h2>
              <ol className="cm-tl">
                {versions.map(v => {
                  const prev = prevOf(v)
                  const withdrawn = v.status === 'superseded' && !v.approved_by
                  const cls = v.status === 'pending' ? 'pending' : v.status === 'approved' ? '' : 'old'
                  return (
                    <li key={v.id} className={cls}>
                      <div className="cm-top">
                        <span><b>v{v.version}</b> {prev ? `${pc(prev.percentage)} → ${pc(v.percentage)}` : `Set at ${pc(v.percentage)}`}</span>
                        <span className={v.status === 'approved' ? 'chip green' : v.status === 'pending' ? 'chip amber' : 'chip'}>{v.status === 'approved' ? 'current' : v.status === 'pending' ? 'awaiting approval' : withdrawn ? 'withdrawn' : 'replaced'}</span>
                      </div>
                      <div className="cm-meta">
                        Proposed <LocalTime ts={v.created_at} /> by {nameOf(team, v.created_by)}
                        {v.approved_by && v.approved_at && <><br />Approved <LocalTime ts={v.approved_at} /> by {nameOf(team, v.approved_by)}</>}
                        {v.note && <><br />{v.note}</>}
                      </div>
                      {v.document_path && <form action={openCommitmentDocument.bind(null, slug)} style={{ marginTop: 4 }}>{act(v.id)}<Submit className="btn sm">Open document</Submit></form>}
                      {v.status === 'pending' && (
                        <div className="row" style={{ marginTop: 8 }}>
                          {approve && (v.created_by === ctx.user.id && !selfOk
                            ? <small>You proposed this, so someone else must approve.</small>
                            : <form action={approveCommitment.bind(null, slug)}>{act(v.id)}<Submit className="btn sm pri">Approve</Submit></form>)}
                          {(manage || approve) && <form action={withdrawCommitment.bind(null, slug)}>{act(v.id)}<Submit className="btn sm danger">Withdraw</Submit></form>}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </>
          )}
        </aside>
      </div>
    </main>
  )
}
