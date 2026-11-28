import Link from 'next/link'
import { Suspense } from 'react'
import type { OrgCtx } from '@/lib/auth'
import { AiButton } from '@/components/AiButton'
import { loadOrg, can, flash } from '@/lib/auth'
import { money, day } from '@/lib/format'
import { defaultRange, loadReport } from '@/lib/reports'
import { pageAllWaves } from '@/lib/parallel'

export default async function Dashboard({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}`)
  const { sb, org } = ctx
  const head = { count: 'exact' as const, head: true }
  const [s, ai, docs, maps, mapsPending, comPending, advPending, openEx] = await Promise.all([
    pageAllWaves<any>((a, b) => sb.from('settlements').select('status').eq('org_id', org.id).order('id').range(a, b)).then(data => ({ data })),
    can(ctx, 'ai.view') ? sb.rpc('ai_usage_this_month', { p_org: org.id }) : Promise.resolve({ data: [] }),
    can(ctx, 'doctors.view') ? sb.from('doctors').select('id', head).eq('org_id', org.id).eq('active', true) : Promise.resolve({ count: null }),
    can(ctx, 'pharmacies.view') ? pageAllWaves<any>((a, b) => sb.from('doctor_pharmacy_map').select('pharmacy_id').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b)).then(data => ({ data })) : Promise.resolve({ data: null }),
    can(ctx, 'mappings.approve') ? sb.from('doctor_pharmacy_map').select('id', head).eq('org_id', org.id).eq('status', 'proposed') : Promise.resolve({ count: 0 }),
    can(ctx, 'commitments.approve') ? sb.from('commitments').select('id', head).eq('org_id', org.id).eq('status', 'pending') : Promise.resolve({ count: 0 }),
    can(ctx, 'advances.approve') ? sb.from('advances').select('id', head).eq('org_id', org.id).eq('status', 'pending') : Promise.resolve({ count: 0 }),
    can(ctx, 'exceptions.view') ? sb.from('match_exceptions').select('id', head).eq('org_id', org.id).eq('status', 'open') : Promise.resolve({ count: 0 }),
  ])
  const by: Record<string, number> = {}
  for (const x of (s.data ?? []) as { status: string }[]) by[x.status] = (by[x.status] ?? 0) + 1
  const tok = (t: string) => ((ai.data ?? []) as { tier: string; tokens: number }[]).find(u => u.tier === t)?.tokens ?? 0
  const mappedPharmacies = new Set(((maps as { data: { pharmacy_id: string }[] | null }).data ?? []).map(x => x.pharmacy_id)).size
  const toApprove = [
    { n: mapsPending.count ?? 0, label: 'doctor–pharmacy mappings', href: '/pharmacies' },
    { n: comPending.count ?? 0, label: 'commitments', href: '/commitments' },
    { n: advPending.count ?? 0, label: 'advances', href: '/advances' },
    { n: openEx.count ?? 0, label: 'matching exceptions', href: '/exceptions' },
  ].filter(x => x.n > 0)
  return (
    <main>
      <h1>Dashboard</h1>
      <div className="meta"><span className="chip blue">Country: {org.country}</span><span className="chip green">Reporting currency: {String(org.reporting_currency).toUpperCase()}</span><span className="chip amber">Plan: {String(org.plan).charAt(0).toUpperCase() + String(org.plan).slice(1)}</span></div>
      {f.error && <div className="flash error" role="alert">Not allowed: {f.error}</div>}
      <div className="kpis sm">
        {can(ctx, 'doctors.view') && <div className="kpi"><div className="l">Doctors registered</div><div className="v">{docs.count ?? 0}</div></div>}
        {can(ctx, 'pharmacies.view') && <div className="kpi"><div className="l">Pharmacies mapped</div><div className="v">{mappedPharmacies}</div></div>}
        <div className="kpi"><div className="l">Pending verification</div><div className="v">{by.pending_verification ?? 0}</div></div>
        <div className="kpi"><div className="l">Pending approval</div><div className="v">{by.verified ?? 0}</div></div>
        <div className="kpi"><div className="l">Awaiting payment</div><div className="v">{by.approved ?? 0}</div></div>
        <div className="kpi"><div className="l">Settlements paid</div><div className="v">{by.paid ?? 0}</div></div>
      </div>
      {toApprove.length > 0 && (
        <div className="card">
          <h2>Waiting for you</h2>
          <p className="sub">{toApprove.map((x, i) => <span key={x.href}>{i > 0 ? ' · ' : ''}<Link href={`/o/${slug}${x.href}`}>{x.n} {x.label}</Link></span>)}</p>
        </div>
      )}
      {can(ctx, 'ai.use') && can(ctx, 'settlements.view') && (
        <div className="card">
          <h2>Monthly summary</h2>
          <p className="sub">A short management summary of any month, written from the figures you can see. Copy it into an email or a report.</p>
          <AiButton slug={slug} mode="summary" label="Write the summary" copy />
        </div>
      )}
      {can(ctx, 'ai.view') && <div className="card"><h2>AI usage this month</h2><p className="sub">Free tokens {tok('free').toLocaleString()} · Paid tokens {tok('paid').toLocaleString()}</p></div>}
      <Suspense fallback={<BusinessSkeleton />}><BusinessSection ctx={ctx} slug={slug} /></Suspense>
    </main>
  )
}

function BusinessSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading business figures">
      <div className="skel" style={{ height: 26, width: 260, margin: '8px 0 12px' }} />
      <div className="kpis">{[0, 1, 2, 3].map(n => <div key={n} className="kpi"><div className="skel" style={{ height: 14, width: '60%' }} /><div className="skel" style={{ height: 28, width: '80%', marginTop: 10 }} /></div>)}</div>
      <div className="card"><div className="skel" style={{ height: 20, width: 200, marginBottom: 12 }} /><div className="skel" style={{ height: 120 }} /></div>
    </div>
  )
}

/** The year's business figures come from the heaviest query on this page, so they stream in after the rest of the dashboard is already on screen. */
async function BusinessSection({ ctx, slug }: { ctx: OrgCtx; slug: string }) {
  const { sb, org } = ctx
  const rng = defaultRange()
  const rep = can(ctx, 'settlements.view') ? await loadReport(ctx, rng.from, rng.to) : null
  const paidRows = can(ctx, 'settlements.view')
    ? (await sb.from('settlements').select('id,doctor_id,payable,currency,paid_on,payment_mode,payment_reference,acknowledgement_path').eq('org_id', org.id).eq('status', 'paid').order('paid_on', { ascending: false }).limit(5)).data ?? []
    : []
  const distTotals = new Map<string, { name: string; net: number; unmatched: number }>()
  for (const d of rep?.distributors ?? []) { const x = distTotals.get(d.distributor_id) ?? { name: d.name, net: 0, unmatched: 0 }; x.net += d.net; x.unmatched += d.unmatched; distTotals.set(d.distributor_id, x) }
  const docName = (id: string) => rep?.doctors.find(d => d.doctor_id === id)?.name ?? id.slice(0, 8)
  if (!rep) return null
  return (
    <>
        <>
          <h2 style={{ margin: '8px 0 12px' }}>Business this year ({rng.from.slice(0, 4)})</h2>
          <div className="kpis">
            <div className="kpi"><div className="l">Eligible business</div><div className="v">{money(rep.totals.eligible, rep.currency)}</div><div className="s">across calculated settlements</div></div>
            <div className="kpi"><div className="l">Doctor entitlement</div><div className="v">{money(rep.totals.entitlement, rep.currency)}</div><div className="s">advances deducted {money(rep.totals.advancesDeducted, rep.currency)}</div></div>
            <div className="kpi"><div className="l">Advances outstanding</div><div className="v">{money(rep.balances.reduce((a, b) => a + b.remaining, 0), rep.currency)}</div><div className="s">approved, not yet deducted</div></div>
            <div className="kpi"><div className="l">Settled</div><div className="v">{money(rep.totals.paid, rep.currency)}</div><div className="s">{rep.counts.paid} paid</div></div>
          </div>
          <div className="card">
            <h2>Settlement pipeline</h2>
            <p className="sub">
              <Link href={`/o/${slug}/settlements?status=draft`}>{rep.counts.draft} draft</Link> · <Link href={`/o/${slug}/settlements?status=pending_verification`}>{rep.counts.pendingVerification} awaiting ASM / MR verification</Link> · <Link href={`/o/${slug}/settlements?status=verified`}>{rep.counts.pendingApproval} awaiting approval</Link> · <Link href={`/o/${slug}/settlements?status=approved`}>{rep.counts.pendingPayment} awaiting payment</Link> · <Link href={`/o/${slug}/settlements?status=on_hold`}>{rep.counts.onHold} on hold</Link>
            </p>
            <p><Link href={`/o/${slug}/reports`}>Open the full reports →</Link></p>
          </div>
          <div className="card scroll">
            <h2>Doctor-wise eligible business</h2>
            {!rep.doctors.length ? <div className="empty">No settlements calculated this year yet.</div> : (
              <table>
                <thead><tr><th>Doctor</th><th>Eligible business</th><th>Entitlement</th><th>Payable</th></tr></thead>
                <tbody>{rep.doctors.slice(0, 5).map(d => <tr key={d.doctor_id}><td><Link href={`/o/${slug}/doctors/${d.doctor_id}`}>{d.name}</Link> <small>({d.code})</small></td><td>{money(d.eligible, rep.currency)}</td><td>{money(d.entitlement, rep.currency)}</td><td><b>{money(d.payable, rep.currency)}</b></td></tr>)}</tbody>
              </table>
            )}
          </div>
          {distTotals.size > 0 && (
            <div className="card scroll">
              <h2>Distributor business ({rng.from.slice(0, 4)})</h2>
              <table>
                <thead><tr><th>Distributor</th><th>Net business</th><th>Not yet matched</th></tr></thead>
                <tbody>{[...distTotals.values()].sort((a, b) => b.net - a.net).map(d => <tr key={d.name}><td>{d.name}</td><td>{money(d.net, rep.currency)}</td><td>{money(d.unmatched, rep.currency)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <div className="card scroll">
            <h2>Recent payments</h2>
            {!paidRows.length ? <div className="empty">No payments recorded yet.</div> : (
              <table>
                <thead><tr><th>Doctor</th><th>Amount</th><th>Date</th><th>Mode</th><th>Reference</th><th>Acknowledgement</th></tr></thead>
                <tbody>{paidRows.map(p => <tr key={p.id}><td><Link href={`/o/${slug}/settlements/${p.id}`}>{docName(p.doctor_id)}</Link></td><td><b>{money(p.payable, p.currency)}</b></td><td>{day(p.paid_on)}</td><td>{p.payment_mode}</td><td className="mono">{p.payment_reference}</td><td>{p.acknowledgement_path ? <span className="chip green">Received</span> : <span className="chip amber">Not attached</span>}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        </>
    </>
  )
}
