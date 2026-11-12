import Link from 'next/link'
import { loadOrg, can, flash } from '@/lib/auth'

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
      <p className="sub">{org.country} · reporting currency {org.reporting_currency} · plan {org.plan}</p>
      {f.error && <div className="flash error" role="alert">Not allowed: {f.error}</div>}
      <div className="kpis">
        {can(ctx, 'doctors.view') && <div className="kpi"><span>Doctors registered</span><b>{docs.count ?? 0}</b></div>}
        {can(ctx, 'pharmacies.view') && <div className="kpi"><span>Pharmacies mapped</span><b>{mappedPharmacies}</b></div>}
        <div className="kpi"><span>Active users</span><b>{m.count ?? 0}</b></div>
        <div className="kpi"><span>Roles</span><b>{r.count ?? 0}</b></div>
        <div className="kpi"><span>Settlements pending</span><b>{(by.pending_verification ?? 0) + (by.verified ?? 0) + (by.approved ?? 0)}</b></div>
        <div className="kpi"><span>Settlements paid</span><b>{by.paid ?? 0}</b></div>
      </div>
      {toApprove.length > 0 && (
        <div className="card">
          <h2>Waiting for you</h2>
          <p className="sub">{toApprove.map((x, i) => <span key={x.href}>{i > 0 ? ' · ' : ''}<Link href={`/o/${slug}${x.href}`}>{x.n} {x.label}</Link></span>)}</p>
        </div>
      )}
      {can(ctx, 'ai.view') && <div className="card"><h2>AI usage this month</h2><p className="sub">Free tokens {tok('free').toLocaleString()} · Paid tokens {tok('paid').toLocaleString()}</p></div>}
      <div className="card"><h2>Next modules</h2><p className="sub">PDF extraction with AI, ASM/MR verification and the settlement workflow arrive in the next phases. The database for them is already in place and tested.</p></div>
    </main>
  )
}
