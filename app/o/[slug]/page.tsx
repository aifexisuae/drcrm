import { loadOrg, can, flash } from '@/lib/auth'

export default async function Dashboard({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}`)
  const { sb, org } = ctx
  const [m, r, s, ai] = await Promise.all([
    sb.from('memberships').select('id', { count: 'exact', head: true }).eq('org_id', org.id).eq('status', 'active'),
    sb.from('roles').select('id', { count: 'exact', head: true }).eq('org_id', org.id),
    sb.from('settlements').select('status').eq('org_id', org.id),
    can(ctx, 'ai.view') ? sb.rpc('ai_usage_this_month', { p_org: org.id }) : Promise.resolve({ data: [] }),
  ])
  const by: Record<string, number> = {}
  for (const x of (s.data ?? []) as { status: string }[]) by[x.status] = (by[x.status] ?? 0) + 1
  const tok = (t: string) => ((ai.data ?? []) as { tier: string; tokens: number }[]).find(u => u.tier === t)?.tokens ?? 0
  return (
    <main>
      <h1>Dashboard</h1>
      <p className="sub">{org.country} · reporting currency {org.reporting_currency} · plan {org.plan}</p>
      {f.error && <div className="flash error" role="alert">Not allowed: {f.error}</div>}
      <div className="kpis">
        <div className="kpi"><span>Active users</span><b>{m.count ?? 0}</b></div>
        <div className="kpi"><span>Roles</span><b>{r.count ?? 0}</b></div>
        <div className="kpi"><span>Settlements pending</span><b>{(by.pending_verification ?? 0) + (by.verified ?? 0) + (by.approved ?? 0)}</b></div>
        <div className="kpi"><span>Settlements paid</span><b>{by.paid ?? 0}</b></div>
      </div>
      {can(ctx, 'ai.view') && <div className="card"><h2>AI usage this month</h2><p className="sub">Free tokens {tok('free').toLocaleString()} · Paid tokens {tok('paid').toLocaleString()}</p></div>}
      <div className="card"><h2>Next modules</h2><p className="sub">Doctors, commitments, advances, statements, matching and the settlement workflow arrive in the next phases. The database for them is already in place and tested.</p></div>
    </main>
  )
}
