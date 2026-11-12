import { notFound } from 'next/navigation'
import { loadOrg, requirePerm } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { day, money, when } from '@/lib/format'
import PrintButton from '@/components/PrintButton'

export default async function PrintStatement({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/settlements/${id}/print`)
  requirePerm(ctx, 'settlements.view')
  const { sb, org } = ctx
  const { data: s } = await sb.from('settlements').select('*').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!s) notFound()
  const [{ data: d }, { data: rule }, { data: sl }, { data: apps }, { data: adjs }, team] = await Promise.all([
    sb.from('doctors').select('code,name,country').eq('id', s.doctor_id).maybeSingle(),
    sb.from('rule_versions').select('version,business_base,credit_notes_deducted').eq('id', s.rule_version_id).maybeSingle(),
    sb.from('settlement_lines').select('pharmacy_id,gross,returns,collected,eligible').eq('settlement_id', id),
    sb.from('advance_applications').select('advance_id,amount').eq('settlement_id', id),
    sb.from('manual_adjustments').select('amount,reason,status').eq('settlement_id', id).eq('status', 'approved'),
    people(ctx),
  ])
  const phIds = [...new Set((sl ?? []).map(l => l.pharmacy_id))]
  const { data: phs } = phIds.length ? await sb.from('pharmacies').select('id,registered_name').in('id', phIds) : { data: [] as { id: string; registered_name: string }[] }
  const advIds = (apps ?? []).map(a => a.advance_id)
  const { data: advs } = advIds.length ? await sb.from('advances').select('id,reference').in('id', advIds) : { data: [] as { id: string; reference: string }[] }
  const by: Record<string, { n: number; gross: number; returns: number; eligible: number }> = {}
  for (const l of sl ?? []) { const p = (by[l.pharmacy_id] ??= { n: 0, gross: 0, returns: 0, eligible: 0 }); p.n++; p.gross += Number(l.gross); p.returns += Number(l.returns); p.eligible += Number(l.eligible) }
  const cur = s.currency as string
  return (
    <main style={{ maxWidth: 820, margin: '0 auto', background: '#fff', padding: 32 }}>
      <style>{`@media print{nav,aside,header,.noprint{display:none!important} body{background:#fff} main{padding:0!important}}`}</style>
      <div className="noprint"><PrintButton /></div>
      <h1>Settlement statement</h1>
      <p><b>{org.name}</b> · Doctor: <b>{d?.name}</b> ({d?.code}) · Period {day(s.period_start)} – {day(s.period_end)} · Status: {s.status}</p>
      <p><small>Business rule v{rule?.version} ({rule?.business_base}{rule?.business_base === 'net' ? `, credit notes ${rule.credit_notes_deducted ? '' : 'not '}deducted` : ''}) · Commitment {Number(s.percentage)}%</small></p>
      <table>
        <thead><tr><th>Pharmacy</th><th>Lines</th><th>Invoiced</th><th>Returns</th><th>Eligible</th></tr></thead>
        <tbody>{Object.entries(by).map(([pid, p]) => <tr key={pid}><td>{phs?.find(x => x.id === pid)?.registered_name}</td><td>{p.n}</td><td>{money(p.gross, cur)}</td><td>{money(p.returns, cur)}</td><td>{money(p.eligible, cur)}</td></tr>)}</tbody>
      </table>
      <table style={{ marginTop: 18 }}>
        <tbody>
          <tr><td>Eligible business</td><td style={{ textAlign: 'right' }}>{money(s.eligible_business, cur)}</td></tr>
          <tr><td>Entitlement at {Number(s.percentage)}%</td><td style={{ textAlign: 'right' }}>{money(s.entitlement, cur)}</td></tr>
          {(apps ?? []).map(a => <tr key={a.advance_id}><td>Less advance {advs?.find(x => x.id === a.advance_id)?.reference}</td><td style={{ textAlign: 'right' }}>− {money(a.amount, cur)}</td></tr>)}
          {(adjs ?? []).map((a, i) => <tr key={i}><td>Adjustment: {a.reason}</td><td style={{ textAlign: 'right' }}>− {money(a.amount, cur)}</td></tr>)}
          <tr><td><b>Payable</b></td><td style={{ textAlign: 'right' }}><b>{money(s.payable, cur)}</b></td></tr>
        </tbody>
      </table>
      <p style={{ marginTop: 18 }}><small>
        Prepared by {nameOf(team, s.created_by)} · Approved by {nameOf(team, s.approved_by)} {s.approved_at ? `(${when(s.approved_at)})` : ''} · Payment authorised by {nameOf(team, s.authorised_by)}
        {s.payment_reference ? ` · Paid ${day(s.paid_on)} by ${s.payment_mode}, ref ${s.payment_reference}` : ''}
      </small></p>
    </main>
  )
}
