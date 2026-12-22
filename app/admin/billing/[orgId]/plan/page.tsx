import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requirePlatformAdmin, flash } from '@/lib/auth'
import { billMonth, loadBilling } from '@/lib/billing/data'
import { Submit } from '@/components/Submit'
import { savePlan } from '../../actions'

export default async function PlanPage({ params, searchParams }: { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string>> }) {
  const { orgId } = await params
  const f = flash(await searchParams)
  const { sb } = await requirePlatformAdmin()
  const { orgs, plans } = await loadBilling(sb, billMonth())
  const org = orgs.find(o => o.org_id === orgId)
  if (!org) notFound()
  const p = plans.filter(x => x.org_id === orgId).sort((a, b) => b.version - a.version)[0]
  const num = (name: keyof NonNullable<typeof p>, label: string, fallback = 0, step = '0.01') => (
    <label className="lbl">{label}<input className="fld" type="number" min="0" step={step} name={name} defaultValue={Number(p?.[name] ?? fallback)} required /></label>
  )
  return (
    <main>
      <p><Link href="/admin/billing">← Billing</Link></p>
      <h1>Price plan: {org.name}</h1>
      <p className="sub">{p ? `Current version ${p.version}. Saving creates version ${p.version + 1}.` : 'No plan yet.'}</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <form action={savePlan.bind(null, orgId)}>
        <div className="card"><h2>Plan</h2><div className="row">
          <label className="lbl">Plan name<input className="fld" name="plan_name" defaultValue={p?.plan_name ?? 'Standard'} required minLength={2} maxLength={80} /></label>
          <label className="lbl">Currency<input className="fld" name="currency" defaultValue={p?.currency ?? org.currency} required maxLength={3} /></label>
          <label className="lbl">Effective from<input className="fld" type="date" name="effective_from" defaultValue={p?.effective_from ?? billMonth()} required /></label>
          {num('tax_pct', 'Tax %', org.country === 'IN' ? 18 : org.country === 'AE' ? 5 : 0)}
        </div></div>
        <div className="card"><h2>Monthly charges</h2><div className="row">
          {num('platform_fee', 'Platform fee')}{num('doctors_included', 'Doctors included', 0, '1')}{num('doctor_rate', 'Rate per extra doctor')}
          {num('statements_included', 'Statements included', 0, '1')}{num('statement_rate', 'Rate per extra statement')}
          {num('ai_markup_pct', 'AI mark-up % (your key only)')}{num('usd_rate', '1 USD in plan currency (for AI)', 0, '0.0001')}
        </div></div>
        <div className="card"><h2>One-time and terms</h2><div className="row">
          {num('setup_fee', 'Setup fee (first bill only)')}{num('trial_months', 'Free trial months', 0, '1')}{num('due_days', 'Payment due in days', 15, '1')}
          <label className="lbl">Part first month<select className="fld" name="prorate" defaultValue={p && !p.prorate ? 'no' : 'yes'}><option value="yes">Platform fee by days</option><option value="no">Charge the full month</option></select></label>
        </div></div>
        <Submit className="btn pri">{p ? 'Save as new version' : 'Save plan'}</Submit>
      </form>
    </main>
  )
}
