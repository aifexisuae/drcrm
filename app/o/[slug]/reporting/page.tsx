import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { day } from '@/lib/format'
import { Submit } from '@/components/Submit'
import { people, nameOf } from '@/lib/members'
import { LocalTime } from '@/components/LocalTime'
import { saveCalendar, setExemption, addRule, toggleRule, removeRule, sendNow, askFollowupAgent } from './actions'

const STATES = ['overdue', 'awaiting', 'failed', 'processing', 'received', 'not_yet_due', 'exempted'] as const
const LABEL: Record<string, string> = { overdue: 'Overdue', awaiting: 'Awaiting', failed: 'Failed', processing: 'Processing', received: 'Received', not_yet_due: 'Not yet due', exempted: 'Not expected' }
const CHIP: Record<string, string> = { overdue: 'chip red', awaiting: 'chip amber', failed: 'chip red', processing: 'chip blue', received: 'chip green', not_yet_due: 'chip', exempted: 'chip' }
const AUD: Record<string, string> = { owner: 'Responsible person', manager: 'Escalation manager', management: 'Everyone who manages distributors' }
const ruleWhen = (d: number) => d < 0 ? `${-d} day${d === -1 ? '' : 's'} before it is due` : d === 0 ? 'On the due date' : `${d} day${d === 1 ? '' : 's'} after it is due`
const FREQ: Record<string, string> = { weekly: 'Weekly', fortnightly: 'Every two weeks', monthly: 'Monthly' }

export default async function StatementTracker({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/reporting`)
  requirePerm(ctx, 'statements.view')
  const manage = can(ctx, 'distributors.manage')
  await ctx.sb.rpc('refresh_expected_statements', { p_org: ctx.org.id })
  const since = new Date(Date.now() - 190 * 86400000).toISOString().slice(0, 10)
  const team = await people(ctx)
  const [{ data: rows }, { data: dists }, { data: cals }, { data: rules }, { data: sent }] = await Promise.all([
    ctx.sb.from('expected_statement_status').select('id,distributor_id,period_start,period_end,due_date,state,days_overdue,file_id,filename,exempt_reason').eq('org_id', ctx.org.id).gte('period_end', since).order('period_start', { ascending: false }).limit(1000),
    ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('distributor_reporting').select('distributor_id,frequency,due_days,grace_days,start_from,active,owner_user_id,manager_user_id').eq('org_id', ctx.org.id),
    ctx.sb.from('reminder_rules').select('id,days_from_due,audience,active').eq('org_id', ctx.org.id).order('days_from_due'),
    ctx.sb.from('reminder_log').select('id,title,audience,user_id,sent_at,expected_id').eq('org_id', ctx.org.id).order('sent_at', { ascending: false }).limit(30),
  ])
  const name = new Map((dists ?? []).map(d => [d.id, d.name]))
  const cal = new Map((cals ?? []).map(c => [c.distributor_id, c]))
  const all = rows ?? []
  const count = (s: string) => all.filter(r => r.state === s).length
  const pick = (STATES as readonly string[]).includes(sp.state) ? sp.state : ''
  const shown = (pick ? all.filter(r => r.state === pick) : all).sort((a, b) => (STATES.indexOf(a.state as never) - STATES.indexOf(b.state as never)) || (b.days_overdue - a.days_overdue) || (a.period_start < b.period_start ? 1 : -1))
  const today = new Date().toISOString().slice(0, 10)
  return (
    <main>
      <h1>Statement tracker</h1>
      <p className="sub">Which distributor statements are expected, which have arrived, and which are late. A statement counts as received when its dates cover the period. Showing the last six months.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      {(cals ?? []).length === 0 ? (
        <div className="card empty">No statement schedule is set up yet. {manage ? 'Open “Statement schedules” below and set one for each distributor.' : 'Ask an administrator to set one up for each distributor.'}</div>
      ) : (
        <>
          <div className="kpis">
            <div className="kpi"><span>Overdue</span><b>{count('overdue')}</b></div>
            <div className="kpi"><span>Awaiting</span><b>{count('awaiting')}</b></div>
            <div className="kpi"><span>Received</span><b>{count('received') + count('processing')}</b></div>
            <div className="kpi"><span>Problems</span><b>{count('failed')}</b></div>
          </div>
          <p style={{ marginBottom: 8 }}>
            Show: 
            <Link href={`/o/${slug}/reporting`}>{pick ? 'all' : <b>all</b>}</Link>
            {STATES.map(s => <span key={s}> · <Link href={`/o/${slug}/reporting?state=${s}`}>{pick === s ? <b>{LABEL[s]} ({count(s)})</b> : `${LABEL[s]} (${count(s)})`}</Link></span>)}
          </p>
          <div className="card listcard"><table>
            <thead><tr><th>Distributor</th><th>Period</th><th>Due</th><th>Status</th><th>Detail</th>{manage && <th />}</tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={6} className="empty">Nothing in this view.</td></tr>}
              {shown.map(r => (
                <tr key={r.id}>
                  <td>{name.get(r.distributor_id) ?? ''}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{day(r.period_start)} – {day(r.period_end)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{day(r.due_date)}</td>
                  <td><span className={CHIP[r.state]}>{LABEL[r.state]}</span></td>
                  <td><small>
                    {r.state === 'overdue' ? `${r.days_overdue} day${r.days_overdue === 1 ? '' : 's'} late` : null}
                    {r.state === 'awaiting' ? (r.due_date < today ? 'In the grace period' : 'Due soon') : null}
                    {r.file_id ? <Link href={`/o/${slug}/statements/${r.file_id}`}>{r.filename}</Link> : null}
                    {r.state === 'exempted' ? r.exempt_reason : null}
                  </small></td>
                  {manage && <td className="act">
                    {(r.state === 'overdue' || r.state === 'awaiting' || r.state === 'failed') && (
                      <form action={askFollowupAgent.bind(null, slug, r.id)} style={{ marginBottom: 6 }}><Submit className="btn sm">Ask AI agent</Submit></form>)}
                    {r.state === 'exempted'
                      ? <form action={setExemption.bind(null, slug, r.id, false)}><Submit className="btn sm">Expect it again</Submit></form>
                      : (r.state === 'overdue' || r.state === 'awaiting' || r.state === 'not_yet_due') && (
                        <details className="edit"><summary className="btn sm">Not expected</summary>
                          <form className="pane" action={setExemption.bind(null, slug, r.id, true)}>
                            <input className="fld" name="reason" placeholder="Reason, e.g. no sales this month" required maxLength={200} />
                            <Submit className="btn sm pri">Save</Submit>
                          </form></details>)}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}

      <details className="card" open={(cals ?? []).length === 0}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Statement schedules</summary>
        <p className="sub" style={{ margin: '8px 0 12px' }}>For each distributor: how often a statement is due, how many days after the period ends, and a grace period before it counts as overdue.</p>
        <table>
          <thead><tr><th>Distributor</th><th>Schedule</th>{manage && <th />}</tr></thead>
          <tbody>{(dists ?? []).map(d => {
            const c = cal.get(d.id)
            return (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td>{c ? <>{FREQ[c.frequency]} · due {c.due_days} days after · {c.grace_days} grace{c.active ? '' : ' · paused'}{c.owner_user_id ? <> · chased by {nameOf(team, c.owner_user_id)}</> : null}</> : <small>Not set up</small>}</td>
                {manage && <td className="act">
                  <details className="edit"><summary className="btn sm">{c ? 'Change' : 'Set up'}</summary>
                    <form className="pane" action={saveCalendar.bind(null, slug, d.id)}>
                      <label className="lbl">How often<select className="fld" name="frequency" defaultValue={c?.frequency ?? 'monthly'}><option value="monthly">Monthly</option><option value="fortnightly">Every two weeks</option><option value="weekly">Weekly</option></select></label>
                      <label className="lbl">Due (days after the period ends)<input className="fld" type="number" name="due_days" min={0} max={90} defaultValue={c?.due_days ?? 7} /></label>
                      <label className="lbl">Grace (extra days)<input className="fld" type="number" name="grace_days" min={0} max={60} defaultValue={c?.grace_days ?? 3} /></label>
                      <label className="lbl">First period starts<input className="fld" type="date" name="start_from" defaultValue={c?.start_from ?? new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)} required /></label>
                      <label className="lbl">Responsible person<select className="fld" name="owner" defaultValue={c?.owner_user_id ?? ''}><option value="">Nobody named</option>{team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
                      <label className="lbl">Escalate to<select className="fld" name="manager" defaultValue={c?.manager_user_id ?? ''}><option value="">Nobody named</option>{team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
                      <label className="perm"><input type="checkbox" name="active" defaultChecked={c?.active ?? true} /><span>Expect statements</span></label>
                      <Submit className="btn sm pri">Save</Submit>
                    </form></details>
                </td>}
              </tr>)
          })}</tbody>
        </table>
      </details>

      <details className="card">
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Reminders</summary>
        <p className="sub" style={{ margin: '8px 0 12px' }}>Your team is reminded automatically when a statement has not arrived. The responsible person is reminded first, then the escalation manager, then everyone who manages distributors. If nobody is named, the next level up is used. Reminders go to your own team only; nothing is sent to distributors. Each reminder is sent once, and stops as soon as the statement arrives or is marked not expected.</p>
        <table>
          <thead><tr><th>When</th><th>Who is reminded</th><th />{manage && <th />}</tr></thead>
          <tbody>
            {(rules ?? []).length === 0 && <tr><td colSpan={4} className="empty">No reminders yet. They are added when you set up the first schedule.</td></tr>}
            {(rules ?? []).map(r => (
              <tr key={r.id}>
                <td>{ruleWhen(r.days_from_due)}</td>
                <td>{AUD[r.audience]}</td>
                <td>{r.active ? <span className="chip green">On</span> : <span className="chip">Off</span>}</td>
                {manage && <td className="act">
                  <form action={toggleRule.bind(null, slug, r.id, r.days_from_due, r.audience, !r.active)}><Submit className="btn sm">{r.active ? 'Turn off' : 'Turn on'}</Submit></form>{' '}
                  <form action={removeRule.bind(null, slug, r.id)}><Submit className="btn sm">Remove</Submit></form>
                </td>}
              </tr>))}
          </tbody>
        </table>
        {manage && <>
          <details className="edit" style={{ marginTop: 10 }}><summary className="btn sm">Add a reminder</summary>
            <form className="pane" action={addRule.bind(null, slug)}>
              <label className="lbl">Days<input className="fld" type="number" name="days" min={0} max={60} defaultValue={2} required /></label>
              <label className="lbl">Relative to the due date<select className="fld" name="timing" defaultValue="after"><option value="before">Before it</option><option value="after">After it (0 = on the day)</option></select></label>
              <label className="lbl">Who is reminded<select className="fld" name="audience" defaultValue="owner"><option value="owner">Responsible person</option><option value="manager">Escalation manager</option><option value="management">Everyone who manages distributors</option></select></label>
              <Submit className="btn sm pri">Add</Submit>
            </form></details>
          <form action={sendNow.bind(null, slug)} style={{ marginTop: 10 }}><Submit className="btn sm">Send due reminders now</Submit></form>
        </>}
        <h3 style={{ margin: '16px 0 6px', fontSize: 14 }}>Reminders sent</h3>
        <table>
          <thead><tr><th>Sent</th><th>To</th><th>Message</th></tr></thead>
          <tbody>
            {(sent ?? []).length === 0 && <tr><td colSpan={3} className="empty">None sent yet.</td></tr>}
            {(sent ?? []).map(l => <tr key={l.id}><td style={{ whiteSpace: 'nowrap' }}><LocalTime ts={l.sent_at} /></td><td>{nameOf(team, l.user_id)}</td><td>{l.title}</td></tr>)}
          </tbody>
        </table>
      </details>
    </main>
  )
}
