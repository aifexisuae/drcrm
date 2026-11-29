import { pageAllWaves } from '@/lib/parallel'
import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { chipClass, day, today } from '@/lib/format'
import { proposeCommitment, approveCommitment, approveAllCommitments, withdrawCommitment, openCommitmentDocument } from './actions'
import { Submit } from '@/components/Submit'

export const maxDuration = 300

export default async function Commitments({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/commitments`)
  requirePerm(ctx, 'commitments.view')
  const manage = can(ctx, 'commitments.manage')
  const approve = can(ctx, 'commitments.approve')
  const sp = await searchParams
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const [{ data: rows, count }, { data: docs }, { data: rule }, team, { count: ready }] = await Promise.all([
    // One page at a time: this screen used to carry every commitment ever made, each with its own buttons.
    ctx.sb.from('commitments').select('id,doctor_id,percentage,start_date,end_date,version,status,note,document_path,created_by,approved_by', { count: 'exact' }).eq('org_id', ctx.org.id).order('created_at', { ascending: false }).order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    pageAllWaves<any>((a, b) => ctx.sb.from('doctors').select('id,code,name').eq('org_id', ctx.org.id).eq('active', true).order('name').order('id').range(a, b)).then(data => ({ data })),
    ctx.sb.from('rule_versions').select('business_base,taxes_included,credit_notes_deducted').eq('org_id', ctx.org.id).eq('status', 'active').maybeSingle(),
    people(ctx),
    ctx.sb.from('commitments').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('status', 'pending').neq('created_by', ctx.user.id),
  ])
  const total = count ?? rows?.length ?? 0, pages = Math.max(1, Math.ceil(total / PAGE))
  const docName = (id: string) => { const d = docs?.find(x => x.id === id); return d ? `${d.name} (${d.code})` : id.slice(0, 8) }
  return (
    <main>
      <h1>Commitments</h1>
      <p className="sub">The agreed percentage and period for each doctor. Every change is a new, dated version, and a second person must approve it. Approved versions are frozen.</p>
      {rule && <p className="sub">Business base for calculations: <b>{rule.business_base}</b> sales{rule.credit_notes_deducted ? ', credit notes deducted' : ''}{rule.taxes_included ? ', taxes included' : ', taxes excluded'}.</p>}
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <form id="propose" className="card" action={proposeCommitment.bind(null, slug)}>
          <h2>Propose a commitment, or change a percentage</h2>
          <p className="sub" style={{ marginTop: 0 }}>A commitment stays in force until it is changed. To change a percentage, propose the new one from the date it should apply. It becomes the next version once approved, and the earlier version is kept on record.</p>
          <div className="row">
            <label className="lbl">Doctor
              <select className="fld" name="doctor_id" defaultValue={/^[0-9a-f-]{36}$/i.test(sp.doctor ?? '') ? sp.doctor : ''}>
                <option value="">All active doctors</option>
                {docs?.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
              </select>
            </label>
            <label className="lbl">Percentage (%)<input className="fld" name="percentage" type="number" step="0.001" min="0.001" max="100" required /></label>
            <label className="lbl">Effective from<input className="fld" type="date" name="start_date" defaultValue={today()} required /></label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label className="lbl">Note<input className="fld" name="note" placeholder="reference to the agreement, optional" /></label>
            <label className="lbl">Supporting document<input className="fld" type="file" name="document" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xlsx,.csv,.txt" /></label>
            <Submit className="btn pri auto">Propose</Submit>
          </div>
        </form>
      )}
      {approve && (() => { const n = ready ?? 0; return n > 0 && (
        <form className="card" action={approveAllCommitments.bind(null, slug)}>
          <div className="row"><p style={{ margin: 0 }}><b>{n}</b> pending commitment{n === 1 ? '' : 's'} proposed by others {n === 1 ? 'is' : 'are'} ready to approve.</p><Submit className="btn pri auto">Approve all {n}</Submit></div>
        </form>) })()}
      <div className="card scroll">
        {!rows?.length ? <div className="empty">No commitments yet.</div> : (
          <table>
            <thead><tr><th>Doctor</th><th>Ver.</th><th>%</th><th>From</th><th>To</th><th>Status</th><th>Proposed by</th><th>Approved by</th><th /></tr></thead>
            <tbody>
              {rows.map(c => (
                <tr key={c.id}>
                  <td>{docName(c.doctor_id)}{c.note ? <><br /><small>{c.note}</small></> : null}
                    {c.document_path && <form action={openCommitmentDocument.bind(null, slug)} style={{ marginTop: 4 }}><input type="hidden" name="id" value={c.id} /><Submit className="btn sm">Open document</Submit></form>}</td>
                  <td>v{c.version}</td><td>{Number(c.percentage)}%</td><td>{day(c.start_date)}</td><td>{c.end_date ? day(c.end_date) : c.status === 'superseded' ? <span className="muted">replaced</span> : <span className="chip blue">until changed</span>}</td>
                  <td><span className={chipClass(c.status)}>{c.status}</span></td>
                  <td>{nameOf(team, c.created_by)}</td><td>{nameOf(team, c.approved_by)}</td>
                  <td>
                    {manage && c.status === 'approved' && <Link className="btn sm" scroll={false} href={`/o/${slug}/commitments?doctor=${c.doctor_id}#propose`}>Change %</Link>}
                    {c.status === 'pending' && (
                      <div className="row">
                        {approve && (c.created_by === ctx.user.id
                          ? <small>You proposed this, so someone else must approve.</small>
                          : <form action={approveCommitment.bind(null, slug)}><input type="hidden" name="id" value={c.id} /><Submit className="btn sm pri">Approve</Submit></form>)}
                        {(manage || approve) && <form action={withdrawCommitment.bind(null, slug)}><input type="hidden" name="id" value={c.id} /><Submit className="btn sm danger">Withdraw</Submit></form>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} commitments {page > 0 && <Link href={`/o/${slug}/commitments?page=${page}`}>← Newer</Link>} {page + 1 < pages && <Link href={`/o/${slug}/commitments?page=${page + 2}`}>Older →</Link>}</p>}
      </div>
    </main>
  )
}
