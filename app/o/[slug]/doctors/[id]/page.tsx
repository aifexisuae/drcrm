import { pageAllWaves } from '@/lib/parallel'
import { ChangeHistory } from '@/components/ChangeHistory'
import { MrLinks } from '@/components/MrLinks'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { mrLoginOn } from '@/lib/workflow'
import { updateDoctor } from '../actions'
import { VersionNote } from '@/components/VersionNote'
import { people, nameOf } from '@/lib/members'
import { chipClass, day, money, today } from '@/lib/format'
import { Avatar, Tag, Who } from '@/components/ui'
import { ProductWiseTable } from '@/components/ProductWiseTable'
import { loadProductWise } from '@/lib/productwise'
import { Submit } from '@/components/Submit'

const LABEL: Record<string, string> = { draft: 'Draft', pending_verification: 'Awaiting verification', verified: 'Verified', approved: 'Approved', on_hold: 'On hold', paid: 'Paid', void: 'Void' }
const chip = (st: string) => (st === 'paid' || st === 'approved' ? 'chip green' : st === 'on_hold' ? 'chip red' : st === 'void' ? 'chip' : 'chip amber')
const n = (v: unknown) => Number(v ?? 0)
const r2 = (x: number) => Math.round(x * 100) / 100

/** One doctor, every period: commitments, chemist links, advances with a running balance, and each settlement. */
export default async function DoctorLedger({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const q = await searchParams
  const f = flash(q)
  const ctx = await loadOrg(slug, `/o/${slug}/doctors/${id}`)
  const mrOn = mrLoginOn(ctx.org)   // the old MR (login) field only shows when MR approval is switched on
  requirePerm(ctx, 'doctors.view')
  const { sb, org } = ctx
  const cur = String(org.reporting_currency)
  // Row-level security already limits an ASM or MR to their own doctors, so an unassigned doctor is simply not found.
  const { data: doc } = await sb.from('doctors').select('id,code,name,specialty,territory,hq,scheme,country,mr_user_id,asm_user_id,active,cleared_till,settlement_cycle,version,updated_at').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!doc) notFound()
  const { data: terrRows } = can(ctx, 'doctors.manage') ? await sb.from('territories').select('name').eq('org_id', org.id).eq('active', true).order('name').limit(5000) : { data: [] as { name: string }[] }
  const { data: hqRows } = can(ctx, 'doctors.manage') ? await sb.from('hq_cities').select('name').eq('org_id', org.id).eq('active', true).order('name').limit(5000) : { data: [] as { name: string }[] }

  const [commits, maps, phs, advs, sets, team] = await Promise.all([
    can(ctx, 'commitments.view') ? sb.from('commitments').select('id,percentage,start_date,end_date,version,status,note,created_by,approved_by,created_at').eq('org_id', org.id).eq('doctor_id', id).order('version', { ascending: false }) : Promise.resolve({ data: null }),
    can(ctx, 'pharmacies.view') ? sb.from('doctor_pharmacy_map').select('id,pharmacy_id,status,valid_from,valid_to,approved_by').eq('org_id', org.id).eq('doctor_id', id).order('valid_from', { ascending: false }) : Promise.resolve({ data: null }),
    can(ctx, 'pharmacies.view') ? pageAllWaves<any>((a, b) => sb.from('pharmacies').select('id,registered_name,code').eq('org_id', org.id).order('id').range(a, b)).then(data => ({ data })) : Promise.resolve({ data: null }),
    can(ctx, 'advances.view') ? sb.from('advances').select('id,amount,currency,paid_on,mode,reference,status').eq('org_id', org.id).eq('doctor_id', id).order('paid_on') : Promise.resolve({ data: null }),
    can(ctx, 'settlements.view') ? sb.from('settlements').select('id,period_start,period_end,status,eligible_business,percentage,entitlement,advances_applied,other_deductions,payable,payment_reference,payment_mode,paid_on').eq('org_id', org.id).eq('doctor_id', id).order('period_start', { ascending: false }) : Promise.resolve({ data: null }),
    people(ctx),
  ])

  const dateOk = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined)
  const pw = can(ctx, 'settlements.view') ? await loadProductWise(ctx, id, dateOk(q.from), dateOk(q.to)) : null
  const advIds = (advs.data ?? []).map(a => a.id)
  const apps = advIds.length ? (await sb.from('advance_applications').select('advance_id,settlement_id,amount').eq('org_id', org.id).in('advance_id', advIds)).data ?? [] : []
  const setById = new Map((sets.data ?? []).map(s => [s.id, s]))
  const pname = (pid: string) => (phs.data ?? []).find(p => p.id === pid)?.registered_name ?? pid.slice(0, 8)

  // Advance ledger: money out when an advance is paid, money back when a settlement deducts it.
  type Ev = { date: string; order: number; text: string; delta: number }
  const events: Ev[] = []
  for (const a of advs.data ?? []) if (a.status === 'approved') events.push({ date: a.paid_on, order: 0, text: `Advance paid · ${a.mode} · ${a.reference}`, delta: n(a.amount) })
  for (const x of apps) {
    const s = setById.get(x.settlement_id)
    if (!s || s.status === 'void') continue
    events.push({ date: s.paid_on ?? s.period_end, order: 1, text: `Deducted in settlement ${day(s.period_start)} – ${day(s.period_end)}${s.status === 'paid' ? '' : ' (not yet paid)'}`, delta: -n(x.amount) })
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
  let run = 0
  const ledger = events.map(e => { run = r2(run + e.delta); return { ...e, balance: run } })

  const live = (sets.data ?? []).filter(s => s.status !== 'void')
  const tot = live.reduce((a, s) => ({ eligible: a.eligible + n(s.eligible_business), entitlement: a.entitlement + n(s.entitlement), payable: a.payable + n(s.payable), paid: a.paid + (s.status === 'paid' ? n(s.payable) : 0) }), { eligible: 0, entitlement: 0, payable: 0, paid: 0 })
  const advancedTotal = (advs.data ?? []).filter(a => a.status === 'approved').reduce((a, x) => a + n(x.amount), 0)
  const deducted = apps.reduce((a, x) => { const s = setById.get(x.settlement_id); return s && s.status !== 'void' ? a + n(x.amount) : a }, 0)
  const t = today()
  const current = (commits.data ?? []).find(c => c.status === 'approved' && c.start_date <= t && (!c.end_date || c.end_date >= t))

  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/doctors`}>← All doctors</Link></p>
      <div className="ent" style={{ marginBottom: 14 }}>
        <Avatar name={doc.name} />
        <div>
          <h1 style={{ margin: 0 }}>{doc.name} <small className="mono">{doc.code}</small></h1>
          <div className="ent-s">
            {doc.specialty ? <Tag>{doc.specialty}</Tag> : null}
            <span className={doc.active ? 'chip green' : 'chip'}>{doc.active ? 'Active' : 'Inactive'}</span>
            {doc.territory ? <span className="chip blue">{doc.territory}</span> : null}
            {doc.hq ? <span className="chip blue">HQ {doc.hq}</span> : <span className="chip amber">HQ missing</span>}
            {doc.scheme ? <span className="chip amber">Scheme {doc.scheme}</span> : null}
            {doc.settlement_cycle === 'quarterly' ? <span className="chip">Settled quarterly</span> : null}
            {mrOn && <><span className="muted">MR</span> <Who label={nameOf(team, doc.mr_user_id)} /> </>}<span className="muted">ASM</span> <Who label={nameOf(team, doc.asm_user_id)} />
          </div>
        </div>
      </div>
      <VersionNote version={doc.version} at={doc.updated_at} />
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {can(ctx, 'doctors.manage') && (
        <details className="add">
          <summary className="btn">Edit doctor</summary>
          <form className="card" action={updateDoctor.bind(null, slug)}>
            <input type="hidden" name="id" value={doc.id} /><input type="hidden" name="from" value="detail" /><input type="hidden" name="expected_version" value={doc.version} />
            <div className="row">
              <label className="lbl">Area<select className="fld" name="territory" required defaultValue={doc.territory ?? ''}>{doc.territory && !terrRows?.some(t => t.name === doc.territory) && <option value={doc.territory}>{doc.territory}</option>}{!doc.territory && <option value="" disabled>Select Area</option>}{terrRows?.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}</select></label>
              <label className="lbl">HQ / City
                <select className="fld" name="hq" required defaultValue={doc.hq && hqRows?.some(h => h.name === doc.hq) ? doc.hq : ''}><option value="" disabled>{hqRows?.length ? 'Select HQ / City' : 'No HQ / City yet'}</option>{hqRows?.map(h => <option key={h.name} value={h.name}>{h.name}</option>)}</select>
                {!hqRows?.length && <small className="muted">Add the list first under <Link href={`/o/${slug}/hq`}>HQ / Cities</Link>.</small>}
              </label>
              <label className="lbl">Scheme<input className="fld" name="scheme" defaultValue={doc.scheme ?? ''} placeholder="e.g. 10+2" /></label>
              <label className="lbl">Settlement cycle
                <select className="fld" name="settlement_cycle" defaultValue={doc.settlement_cycle ?? 'monthly'}>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar)</option>
                </select>
              </label>
              {mrOn && <label className="lbl">Medical representative (login)<select className="fld" name="mr_user_id" defaultValue={doc.mr_user_id ?? ''}><option value="">— none —</option>{team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>}
              <label className="lbl">Area sales manager<select className="fld" name="asm_user_id" defaultValue={doc.asm_user_id ?? ''}><option value="">— none —</option>{team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
              <label className="lbl">Cleared till<input className="fld" type="date" name="cleared_till" defaultValue={doc.cleared_till ?? ''} /></label>
              <label className="lbl">Status<select className="fld" name="active" defaultValue={String(doc.active)}><option value="true">Active</option><option value="false">Inactive</option></select></label>
            </div>
            <div className="row" style={{ marginTop: 14 }}><Submit className="btn pri auto">Save changes</Submit></div>
          </form>
        </details>
      )}
      <p className="sub">Doctor ledger: every commitment version, chemist link, advance and settlement for this doctor, across all periods.</p>

      <div className="kpis sm">
        {sets.data && <div className="kpi"><div className="l">Eligible business (all periods)</div><div className="v">{money(r2(tot.eligible), cur)}</div></div>}
        {sets.data && <div className="kpi"><div className="l">Entitlement</div><div className="v">{money(r2(tot.entitlement), cur)}</div></div>}
        {advs.data && <div className="kpi"><div className="l">Advances paid</div><div className="v">{money(r2(advancedTotal), cur)}</div></div>}
        {advs.data && <div className="kpi"><div className="l">Advance balance</div><div className="v">{money(r2(advancedTotal - deducted), cur)}</div></div>}
        {sets.data && <div className="kpi"><div className="l">Paid so far</div><div className="v">{money(r2(tot.paid), cur)}</div></div>}
        {commits.data && <div className="kpi"><div className="l">Current commitment</div><div className="v">{current ? `${n(current.percentage)}%` : '—'}</div></div>}
      </div>

      {pw && (
        <div className="card scroll">
          <h2>Product-wise purchase</h2>
          <p className="sub">What this doctor’s mapped chemists bought and received free, by product, from stock and sale statements. Values use the price in force at the end of the period. Free quantity is shown for information and is not counted in the payable.</p>
          <form method="get" className="row" style={{ marginBottom: 12 }}>
            <label className="lbl">From<input className="fld" type="date" name="from" defaultValue={pw.from} /></label>
            <label className="lbl">To<input className="fld" type="date" name="to" defaultValue={pw.to} /></label>
            <Submit className="btn auto">Show</Submit>
          </form>
          {!pw.hasData ? <div className="empty">No stock and sale data for this doctor’s approved chemists{pw.from ? ` between ${day(pw.from)} and ${day(pw.to)}` : ' yet'}.</div>
            : <ProductWiseTable rows={pw.rows} totals={pw.totals} products={pw.products} pharmacies={pw.pharmacies} distributors={pw.distributors} currency={cur} />}
        </div>
      )}

      {sets.data && (
        <div className="card scroll">
          <h2>Settlements by period</h2>
          {!sets.data.length ? <div className="empty">No settlements yet.</div> : (
            <table>
              <thead><tr><th>Period</th><th>Status</th><th>Eligible</th><th>%</th><th>Entitlement</th><th>Advances</th><th>Other</th><th>Payable</th><th>Payment</th></tr></thead>
              <tbody>
                {sets.data.map(s => (
                  <tr key={s.id}>
                    <td><Link href={`/o/${slug}/settlements/${s.id}`}>{day(s.period_start)} – {day(s.period_end)}</Link></td>
                    <td><span className={chip(s.status)}>{LABEL[s.status]}</span></td>
                    <td>{money(s.eligible_business, cur)}</td><td>{n(s.percentage)}%</td><td>{money(s.entitlement, cur)}</td>
                    <td>{money(s.advances_applied, cur)}</td><td>{money(s.other_deductions, cur)}</td><td><b>{money(s.payable, cur)}</b></td>
                    <td>{s.status === 'paid' ? <>{day(s.paid_on)}<br /><small>{s.payment_mode} · {s.payment_reference}</small></> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {advs.data && (
        <div className="card scroll">
          <h2>Advance ledger</h2>
          <p className="sub">Each advance adds to the balance; each settlement that deducts it brings the balance down. An advance is never deducted twice.</p>
          {!ledger.length ? <div className="empty">No approved advances.</div> : (
            <table>
              <thead><tr><th>Date</th><th>Entry</th><th>Amount</th><th>Running balance</th></tr></thead>
              <tbody>
                {ledger.map((e, i) => (
                  <tr key={i}><td>{day(e.date)}</td><td>{e.text}</td><td>{e.delta < 0 ? '− ' : '+ '}{money(Math.abs(e.delta), cur)}</td><td><b>{money(e.balance, cur)}</b></td></tr>
                ))}
              </tbody>
            </table>
          )}
          {(advs.data ?? []).some(a => a.status !== 'approved') && <p className="sub">Advances awaiting approval are not counted: {(advs.data ?? []).filter(a => a.status !== 'approved').length}.</p>}
        </div>
      )}

      {commits.data && (
        <div className="card scroll">
          <h2>Commitment history</h2>
          {!commits.data.length ? <div className="empty">No commitments yet.</div> : (
            <table>
              <thead><tr><th>Version</th><th>%</th><th>Proposed on</th><th>Status</th><th>Proposed by</th><th>Approved by</th></tr></thead>
              <tbody>
                {commits.data.map(c => (
                  <tr key={c.id}><td>v{c.version}{c.note ? <><br /><small>{c.note}</small></> : null}</td><td>{n(c.percentage)}%</td><td>{day(c.created_at.slice(0, 10))}</td>
                    <td><span className={chipClass(c.status)}>{c.status}</span></td><td>{nameOf(team, c.created_by)}</td><td>{nameOf(team, c.approved_by)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {maps.data && (
        <div className="card scroll">
          <h2>Chemist links</h2>
          {!maps.data.length ? <div className="empty">No chemists linked.</div> : (
            <table>
              <thead><tr><th>Chemist</th><th>Status</th><th>Valid from</th><th>Valid to</th><th>Approved by</th></tr></thead>
              <tbody>
                {maps.data.map(m => (
                  <tr key={m.id}><td><Link href={`/o/${slug}/pharmacies/${m.pharmacy_id}`}>{pname(m.pharmacy_id)}</Link></td><td><span className={chipClass(m.status)}>{m.status}</span></td><td>{day(m.valid_from)}</td><td>{day(m.valid_to)}</td><td>{nameOf(team, m.approved_by)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      <MrLinks sb={ctx.sb} orgId={ctx.org.id} slug={slug} kind="doctor" ownerId={doc.id} manage={can(ctx, 'doctors.manage')} />
      <ChangeHistory sb={ctx.sb} orgId={ctx.org.id} entity="doctors" id={doc.id} />
    </main>
  )
}
