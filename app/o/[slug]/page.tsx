import Link from 'next/link'
import { loadOrg, can, flash } from '@/lib/auth'
import { money } from '@/lib/format'
import { defaultRange, loadReport } from '@/lib/reports'

export default async function Dashboard({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}`)
  const { sb, org } = ctx
  const head = { count: 'exact' as const, head: true }
  const [m, r, s, ai, docs, maps, mapsPending, comPending, advPending, openEx] = await Promise.all([
    sb.from('memberships').select('id', head).eq('org_id', org.id).eq('status', 'active'),
    sb.from('roles').select('id', head).eq('org_id', org.id),
    sb.from('settlements').select('status').eq('org_id', org.id),
    can(ctx, 'ai.view') ? sb.rpc('ai_usage_this_month', { p_org: org.id }) : Promise.resolve({ data: [] }),
    can(ctx, 'doctors.view') ? sb.from('doctors').select('id', head).eq('org_id', org.id).eq('active', true) : Promise.resolve({ count: null }),
    can(ctx, 'pharmacies.view') ? sb.from('doctor_pharmacy_map').select('pharmacy_id').eq('org_id', org.id).eq('status', 'approved') : Promise.resolve({ data: null }),
    can(ctx, 'mappings.approve') ? sb.from('doctor_pharmacy_map').select('id', head).eq('org_id', org.id).eq('status', 'proposed') : Promise.resolve({ count: 0 }),
    can(ctx, 'commitments.approve') ? sb.from('commitments').select('id', head).eq('org_id', org.id).eq('status', 'pending') : Promise.resolve({ count: 0 }),
    can(ctx, 'advances.approve') ? sb.from('advances').select('id', head).eq('org_id', org.id).eq('status', 'pending') : Promise.resolve({ count: 0 }),
    can(ctx, 'exceptions.view') ? sb.from('match_exceptions').select('id', head).eq('org_id', org.id).eq('status', 'open') : Promise.resolve({ count: 0 }),
  ])
  const rng = defaultRange()
  const rep = can(ctx, 'settlements.view') ? await loadReport(ctx, rng.from, rng.to) : null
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
        <div className="kpi"><div className="l">Active users</div><div className="v">{m.count ?? 0}</div></div>
        <div className="kpi"><div className="l">Roles</div><div className="v">{r.count ?? 0}</div></div>
        <div className="kpi"><div className="l">Settlements pending</div><div className="v">{(by.pending_verification ?? 0) + (by.verified ?? 0) + (by.approved ?? 0)}</div></div>
        <div className="kpi"><div className="l">Settlements paid</div><div className="v">{by.paid ?? 0}</div></div>
      </div>
      {toApprove.length > 0 && (
        <div className="card">
          <h2>Waiting for you</h2>
          <p className="sub">{toApprove.map((x, i) => <span key={x.href}>{i > 0 ? ' · ' : ''}<Link href={`/o/${slug}${x.href}`}>{x.n} {x.label}</Link></span>)}</p>
        </div>
      )}
      {can(ctx, 'ai.view') && <div className="card"><h2>AI usage this month</h2><p className="sub">Free tokens {tok('free').toLocaleString()} · Paid tokens {tok('paid').toLocaleString()}</p></div>}
      {rep && (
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
        </>
      )}
    </main>
  )
}
