import 'server-only'
import type { OrgCtx, Row } from '@/lib/auth'
import { can } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { people, nameOf, type Person } from '@/lib/members'
import { chemistName, day, money } from '@/lib/format'
import { loadReport, defaultRange } from '@/lib/reports'
import { runAI } from './router'
import { mrLoginOn } from '@/lib/workflow'
import { defer } from '@/lib/defer'
import type { ChatMessage } from './providers'
import {
  SYSTEM_PROMPT, PROCESS_HELP, clip, topics, mentionedDoctors, rankCandidates, monthRange, explainSettlementText, reminderFallback, statusText,
  questionMonth, salesFactsText, type Card, type Candidate, type SettlementFacts, type SalesFacts,
} from './assistant-core'

export type Mode = 'chat' | 'explain' | 'match' | 'reminder' | 'summary'
export type AssistInput = { mode: Mode; question?: string; history?: { role: 'user' | 'assistant'; content: string }[]; id?: string; month?: string }
export type AssistResult = { ok: boolean; text: string; cards: Card[]; candidates?: Candidate[]; model?: string; degraded?: boolean; error?: string; ms?: { facts: number; model: number; total: number } }

const n = (v: unknown) => Number(v ?? 0)
const NO_AI = 'The AI models are not reachable right now (an administrator can check AI models). Here is what the system itself can tell you.'

/* ------------------------------------------------------------------ waiting for this user */

/**
 * Everything that is waiting for THIS person, worked out by code from the same rules the pages enforce
 * (including "you created it, so someone else must approve"). Read through the user's own session, so RLS applies.
 */
export async function waitingFor(ctx: OrgCtx): Promise<Card[]> {
  const { sb, org, user } = ctx
  const slug = org.slug as string
  const cards: Card[] = []
  const head = { count: 'exact' as const, head: true }

  const { data: sets } = can(ctx, 'settlements.view')
    ? await sb.from('settlements').select('id,doctor_id,status,period_start,period_end,created_by,approved_by,authorised_by,submitted_at,payable,currency')
      .eq('org_id', org.id).in('status', ['draft', 'pending_verification', 'verified', 'approved', 'on_hold']).order('created_at', { ascending: false }).limit(60)
    : { data: [] as Row[] }
  const docIds = [...new Set((sets ?? []).map(s => s.doctor_id))]
  const [{ data: docs }, { data: appr }] = await Promise.all([
    docIds.length ? sb.from('doctors').select('id,name,asm_user_id,mr_user_id').in('id', docIds) : Promise.resolve({ data: [] as Row[] }),
    (sets ?? []).some(s => s.status === 'pending_verification')
      ? sb.from('settlement_approvals').select('settlement_id,step,decision,decided_at').in('settlement_id', (sets ?? []).filter(s => s.status === 'pending_verification').map(s => s.id)).order('id')
      : Promise.resolve({ data: [] as Row[] }),
  ])
  const D = (id: string) => docs?.find(d => d.id === id)
  for (const s of sets ?? []) {
    const d = D(s.doctor_id); const nm = d?.name ?? 'a doctor'
    const per = `${day(s.period_start)} – ${day(s.period_end)}`; const href = `/o/${slug}/settlements/${s.id}`
    const amt = money(s.payable, s.currency)
    if (s.status === 'pending_verification') {
      const done = (step: string) => [...(appr ?? [])].reverse().find(a => a.settlement_id === s.id && a.step === step && (!s.submitted_at || a.decided_at >= s.submitted_at))?.decision === 'approved'
      if (can(ctx, 'settlements.verify_asm') && d?.asm_user_id === user.id && !done('asm')) cards.push({ title: `Confirm business for ${nm}`, detail: `${per} · payable ${amt} · you are the ASM`, href, action: 'Open and confirm', tone: 'amber' })
      else if (mrLoginOn(org) && can(ctx, 'settlements.verify_mr') && d?.mr_user_id === user.id && !done('mr')) cards.push({ title: `Confirm business for ${nm}`, detail: `${per} · payable ${amt} · you are the MR`, href, action: 'Open and confirm', tone: 'amber' })
    } else if (s.status === 'verified') {
      if (can(ctx, 'settlements.approve') && s.created_by !== user.id) cards.push({ title: `Approve settlement for ${nm}`, detail: `${per} · payable ${amt}`, href, action: 'Open and approve', tone: 'blue' })
    } else if (s.status === 'approved') {
      if (!s.authorised_by && can(ctx, 'settlements.authorise_payment') && s.created_by !== user.id && s.approved_by !== user.id)
        cards.push({ title: `Authorise payment for ${nm}`, detail: `${per} · payable ${amt}`, href, action: 'Open and authorise', tone: 'blue' })
      if (s.authorised_by && can(ctx, 'settlements.record_payment')) cards.push({ title: `Record payment for ${nm}`, detail: `${per} · payable ${amt} · authorised`, href, action: 'Open and record', tone: 'green' })
    } else if (s.status === 'draft' && can(ctx, 'settlements.calculate')) {
      cards.push({ title: `Draft settlement for ${nm}`, detail: `${per} · review and submit`, href, action: 'Open draft' })
    } else if (s.status === 'on_hold' && (can(ctx, 'settlements.approve') || can(ctx, 'compliance.approve'))) {
      cards.push({ title: `On hold: ${nm}`, detail: `${per} · release once resolved`, href, action: 'Open', tone: 'red' })
    }
  }
  const [ex, com, adv, map] = await Promise.all([
    can(ctx, 'exceptions.resolve') ? sb.from('match_exceptions').select('id', head).eq('org_id', org.id).eq('status', 'open') : Promise.resolve({ count: 0 }),
    can(ctx, 'commitments.approve') ? sb.from('commitments').select('id', head).eq('org_id', org.id).eq('status', 'pending').neq('created_by', user.id) : Promise.resolve({ count: 0 }),
    can(ctx, 'advances.approve') ? sb.from('advances').select('id', head).eq('org_id', org.id).eq('status', 'pending').neq('entered_by', user.id) : Promise.resolve({ count: 0 }),
    can(ctx, 'mappings.approve') ? sb.from('doctor_pharmacy_map').select('id', head).eq('org_id', org.id).eq('status', 'proposed') : Promise.resolve({ count: 0 }),
  ])
  if ((ex.count ?? 0) > 0) cards.push({ title: `${ex.count} matching exception${ex.count === 1 ? '' : 's'} to resolve`, detail: 'Lines that could not be matched safely to a chemist', href: `/o/${slug}/exceptions`, action: 'Open exceptions', tone: 'amber' })
  if ((com.count ?? 0) > 0) cards.push({ title: `${com.count} commitment${com.count === 1 ? '' : 's'} to approve`, detail: 'Proposed by someone else', href: `/o/${slug}/commitments`, action: 'Open commitments', tone: 'blue' })
  if ((adv.count ?? 0) > 0) cards.push({ title: `${adv.count} advance${adv.count === 1 ? '' : 's'} to approve`, detail: 'Entered by someone else', href: `/o/${slug}/advances`, action: 'Open advances', tone: 'blue' })
  if ((map.count ?? 0) > 0) cards.push({ title: `${map.count} doctor–chemist mapping${map.count === 1 ? '' : 's'} to approve`, detail: 'Proposed mappings', href: `/o/${slug}/pharmacies`, action: 'Open chemists', tone: 'blue' })
  return cards.slice(0, 12)
}

/* ------------------------------------------------------------------ sales facts (governed measures from migration 35) */

/** Reads the sales measures through the person's own session, so row level security decides what they can see. */
async function salesFacts(ctx: OrgCtx, question: string): Promise<{ text: string; link: Card } | null> {
  const { sb, org } = ctx
  const slug = org.slug as string
  const today = new Date()
  const asked = questionMonth(question, today)
  const trendRes = await sb.rpc('kpi_trend', { p_org: org.id, p_months: 12, p_dist: null, p_end: today.toISOString().slice(0, 10) })
  const trend = ((trendRes.data ?? []) as { month: string; net: string; target: string | null }[]).map(t => ({ ym: String(t.month).slice(0, 7), net: n(t.net), target: t.target == null ? null : n(t.target) }))
  const latest = [...trend].reverse().find(t => t.net !== 0)
  const ym = asked ?? latest?.ym
  if (!ym) return { text: 'SALES: no sales are saved yet, so there is nothing to report.', link: { title: 'Sales insights', detail: 'Growth, targets, chemists and products', href: `/o/${slug}/insights`, action: 'Open sales insights' } }
  const m = monthRange(ym)
  const [ov, ch, bd, bp, bc, ex] = await Promise.all([
    sb.rpc('kpi_overview', { p_org: org.id, p_month: m.from, p_dist: null }),
    sb.rpc('kpi_chemists', { p_org: org.id, p_from: `${m.from.slice(0, 4)}-01-01`, p_to: m.to, p_dist: null, p_limit: 10 }),
    sb.rpc('kpi_split', { p_org: org.id, p_from: m.from, p_to: m.to, p_by: 'distributor', p_dist: null }),
    sb.rpc('kpi_split', { p_org: org.id, p_from: m.from, p_to: m.to, p_by: 'product', p_dist: null }),
    sb.rpc('kpi_split', { p_org: org.id, p_from: m.from, p_to: m.to, p_by: 'category', p_dist: null }),
    sb.from('expected_statement_status').select('state').eq('org_id', org.id).lte('period_start', m.to).gte('period_end', m.from).limit(2000),
  ])
  const o = ((ov.data ?? [])[0] ?? {}) as Record<string, unknown>
  if (!(ov.data ?? []).length) return null
  const state = (k: string) => (ex.data ?? []).filter((r: Row) => r.state === k).length
  const sp = (r: { data: unknown }) => ((r.data ?? []) as { label: string; value: string; share: string }[]).map(x => ({ label: x.label, value: n(x.value), share: n(x.share) }))
  const cs = (ch.data ?? []) as { rank: number; name: string; value: string; share: string; abc: string; chemists_total: number }[]
  const f: SalesFacts = {
    monthLabel: m.label, usedLatest: !asked,
    o: { net: n(o.net), returns: n(o.returns), lines: n(o.lines), prev_month: n(o.prev_month), prev_year: n(o.prev_year), ytd: n(o.ytd), prev_ytd: n(o.prev_ytd), active_chemists: n(o.active_chemists), new_chemists: n(o.new_chemists), lapsed_chemists: n(o.lapsed_chemists), top10_share: n(o.top10_share), target: o.target == null ? null : n(o.target) },
    trend: trend.map(t => ({ label: monthRange(t.ym).label, net: t.net, target: t.target })),
    chemists: cs.map(c => ({ rank: n(c.rank), name: chemistName(c.name), value: n(c.value), share: n(c.share), abc: c.abc })), chemistsTotal: n(cs[0]?.chemists_total),
    splits: [{ title: `By distributor, ${m.label}`, rows: sp(bd) }, { title: `By product, ${m.label}`, rows: sp(bp) }, { title: `By sales category, ${m.label}`, rows: sp(bc) }],
    statements: { overdue: state('overdue'), awaiting: state('awaiting'), failed: state('failed'), received: state('received') + state('processing') },
  }
  return { text: salesFactsText(f, v => money(v, ctx.org.reporting_currency as string)), link: { title: `Sales insights, ${m.label}`, detail: 'Growth, targets, chemists, products and distributors', href: `/o/${slug}/insights?month=${m.ym}`, action: 'Open sales insights' } }
}

/* ------------------------------------------------------------------ facts for chat */

async function chatFacts(ctx: OrgCtx, question: string, waitingP: Promise<Card[]>): Promise<{ facts: string; links: Card[]; waiting: Card[] }> {
  const { sb, org } = ctx
  const slug = org.slug as string
  const t = topics(question)
  const cur = org.reporting_currency as string
  const fmt = (v: unknown) => money(v as number, cur)
  const head: string[] = [`TODAY: ${new Date().toISOString().slice(0, 10)}\nORGANISATION: ${org.name}. Reporting currency ${cur}.\nSIGNED-IN ROLE: ${ctx.roleName}`]
  const links: Card[] = []
  // Only gather what the question can need. Everything that is needed is fetched at the same time, not one after another.
  const overview = t.money || t.distributors || t.advances || /overview|how (are|is) (we|things|it|business)|summary|status|doing|year/i.test(question)
  const wantDocs = /\b(dr\.?|doctor|doctors)\b/i.test(question) || t.money || t.advances || overview
  const docsP = wantDocs && can(ctx, 'doctors.view') ? Promise.resolve(sb.from('doctors').select('id,code,name,specialty,territory,hq,active,mr_user_id,asm_user_id').eq('org_id', org.id).limit(3000)).then(r => r.data ?? []) : Promise.resolve([] as Row[])
  const yr = defaultRange()
  const repP = overview && can(ctx, 'settlements.view') ? loadReport(ctx, yr.from, yr.to, t.distributors) : Promise.resolve(null)
  const salesP = t.sales && can(ctx, 'statements.view') ? salesFacts(ctx, question) : Promise.resolve(null)
  const exP = t.exceptions && can(ctx, 'exceptions.view')
    ? Promise.resolve(sb.from('match_exceptions').select('line_id,kind,confidence,detail').eq('org_id', org.id).eq('status', 'open').order('created_at').limit(15)).then(r => r.data ?? [])
    : Promise.resolve(null)
  const [waiting, docs, rep, sales, exs] = await Promise.all([waitingP, docsP, repP, salesP, exP])
  const parts = [...head]
  parts.push('WAITING FOR THIS PERSON (computed by the system, in priority order):\n' + (waiting.length ? waiting.map(c => `- ${c.title} (${c.detail})`).join('\n') : '- Nothing is waiting for them.'))
  let team: Person[] = []

  if (rep) {
    parts.push(`BUSINESS THIS YEAR (${yr.from.slice(0, 4)}, settlements not void, as visible to this person):
- Counts: draft ${rep.counts.draft}, awaiting ASM/MR ${rep.counts.pendingVerification}, awaiting approval ${rep.counts.pendingApproval}, awaiting payment ${rep.counts.pendingPayment}, on hold ${rep.counts.onHold}, paid ${rep.counts.paid}
- Totals: eligible business ${fmt(rep.totals.eligible)}, entitlement ${fmt(rep.totals.entitlement)}, advances deducted ${fmt(rep.totals.advancesDeducted)}, payable ${fmt(rep.totals.payable)}, paid ${fmt(rep.totals.paid)}`)
    if (rep.doctors.length) parts.push('DOCTORS BY ELIGIBLE BUSINESS (top 10):\n' + rep.doctors.slice(0, 10).map(d => `- ${d.name} (${d.code}): eligible ${fmt(d.eligible)}, entitlement ${fmt(d.entitlement)}, advances ${fmt(d.advances)}, payable ${fmt(d.payable)}, paid ${fmt(d.paid)}, in flight ${fmt(d.inFlight)}`).join('\n'))
    if (can(ctx, 'advances.view') && rep.balances.length) parts.push('ADVANCE BALANCES (approved advances not yet deducted, all time):\n' + rep.balances.slice(0, 15).map(b => `- ${b.name} (${b.code}): advanced ${fmt(b.advanced)}, deducted ${fmt(b.deducted)}, remaining ${fmt(b.remaining)}`).join('\n'))
    if (t.distributors && rep.distributors?.length) {
      const m = new Map<string, { net: number; un: number; fl: number }>()
      for (const d of rep.distributors) { const x = m.get(d.name) ?? { net: 0, un: 0, fl: 0 }; x.net += d.net; x.un += d.unmatched; x.fl += d.floating; m.set(d.name, x) }
      parts.push('DISTRIBUTOR BUSINESS THIS YEAR:\n' + [...m].map(([k, v]) => `- ${k}: net ${fmt(v.net)}, not yet matched ${fmt(v.un)}, floating (chemist not in master) ${fmt(v.fl)}`).join('\n'))
    }
  }
  if (sales) { parts.push(sales.text); links.push(sales.link) }

  const named = mentionedDoctors<Row & { name: string }>(question, (docs ?? []) as (Row & { name: string })[])
  if (named.length) {
    team = await people(ctx)
    const per = await Promise.all(named.map(async d => {
      const [{ data: coms }, { data: sets }, { data: advs }] = await Promise.all([
        sb.from('commitments').select('version,percentage,status,start_date,end_date').eq('doctor_id', d.id).order('version'),
        sb.from('settlements').select('period_start,period_end,status,eligible_business,percentage,entitlement,advances_applied,other_deductions,payable,paid_on,payment_mode,payment_reference').eq('doctor_id', d.id).neq('status', 'void').order('period_start', { ascending: false }).limit(8),
        can(ctx, 'advances.view') ? sb.from('advances').select('amount,currency,paid_on,reference,status').eq('doctor_id', d.id).order('paid_on') : Promise.resolve({ data: [] as Row[] }),
      ])
      return { d, coms, sets, advs }
    }))
    for (const { d, coms, sets, advs } of per) {
      parts.push(`DOCTOR ${d.name} (${d.code})${d.specialty ? `, ${d.specialty}` : ''}${d.territory ? `, territory ${d.territory}` : ''}${d.hq ? `, HQ ${d.hq}` : ''}. MR: ${nameOf(team, d.mr_user_id)}. ASM: ${nameOf(team, d.asm_user_id)}.
Commitments: ${(coms ?? []).map(c => `v${c.version} ${n(c.percentage)}% ${c.status} from ${c.start_date}${c.end_date ? ` to ${c.end_date}` : ''}`).join('; ') || 'none visible'}
Settlements (latest first): ${(sets ?? []).map(s => `${s.period_start} to ${s.period_end} ${s.status}: eligible ${fmt(s.eligible_business)}, ${n(s.percentage)}% = ${fmt(s.entitlement)}, advances ${fmt(s.advances_applied)}, other ${fmt(s.other_deductions)}, payable ${fmt(s.payable)}${s.paid_on ? `, paid ${s.paid_on} by ${s.payment_mode} ref ${s.payment_reference}` : ''}`).join(' | ') || 'none visible'}
Advances: ${(advs ?? []).map(a => `${fmt(a.amount)} on ${a.paid_on} ref ${a.reference} (${a.status})`).join('; ') || 'none visible'}`)
      links.push({ title: `${d.name}: full ledger`, detail: 'Settlements, advances and commitments in one place', href: `/o/${slug}/doctors/${d.id}`, action: 'Open ledger' })
    }
  }

  if (exs) {
    const ids = exs.map(e => e.line_id).filter(Boolean) as string[]
    const { data: lines } = ids.length ? await sb.from('statement_lines').select('id,invoice_ref,pharmacy_name_raw,value').in('id', ids) : { data: [] as Row[] }
    parts.push(`OPEN MATCHING EXCEPTIONS (${exs.length} shown, oldest first):\n` + (exs.map(e => {
      const l = lines?.find(x => x.id === e.line_id)
      return `- ${e.kind}${e.confidence ? ` ${n(e.confidence)}%` : ''}: ${l ? `${l.pharmacy_name_raw}, invoice ${l.invoice_ref}, ${fmt(l.value)}` : ''} ${e.detail ?? ''}`.trim()
    }).join('\n') || '- None open.'))
    links.push({ title: 'Matching exceptions', detail: 'Resolve them one by one; use "Suggest a match" on each', href: `/o/${slug}/exceptions`, action: 'Open exceptions' })
  }
  return { facts: clip(parts.join('\n\n'), 12000), links, waiting }
}

/* ------------------------------------------------------------------ helpers shared by the modes */

async function tooBusy(ctx: OrgCtx): Promise<boolean> {
  const since = new Date(Date.now() - 60_000).toISOString()
  const { count } = await supabaseAdmin().from('ai_usage').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('user_id', ctx.user.id).like('purpose', 'assistant%').gte('created_at', since)
  return (count ?? 0) >= 20
}

async function model(ctx: OrgCtx, mode: Mode, system: string, messages: ChatMessage[]) {
  return runAI({ orgId: ctx.org.id, userId: ctx.user.id, purpose: `assistant.${mode}`, light: true, interactive: { timeoutMs: 25_000, maxTokens: 500 }, deadline: Date.now() + 45_000, messages: [{ role: 'system', content: system }, ...messages] })
}

async function audit(ctx: OrgCtx, mode: Mode, detail: Record<string, unknown>) {
  await defer(() => ctx.sb.rpc('log_event', { p_org: ctx.org.id, p_action: `ai.assistant_${mode}`, p_entity: 'assistant', p_entity_id: ctx.org.id, p_details: detail }))
}

/* ------------------------------------------------------------------ settlement context (explain + reminder) */

async function settlementContext(ctx: OrgCtx, id: string) {
  const { sb, org, user } = ctx
  const { data: s } = await sb.from('settlements').select('*').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!s) return null
  const admin = supabaseAdmin()   // same joins the settlement page makes, after the row-level check above passed
  const [{ data: doc }, { data: rule }, { data: com }, { data: sl }, { data: apps }, { data: adjs }, { data: appr }, team] = await Promise.all([
    sb.from('doctors').select('code,name,mr_user_id,asm_user_id').eq('id', s.doctor_id).maybeSingle(),
    admin.from('rule_versions').select('version,business_base,credit_notes_deducted').eq('id', s.rule_version_id).maybeSingle(),
    sb.from('commitments').select('version,percentage').eq('id', s.commitment_id).maybeSingle(),
    sb.from('settlement_lines').select('pharmacy_id,gross,returns,eligible').eq('settlement_id', id).eq('org_id', org.id),
    sb.from('advance_applications').select('advance_id,amount').eq('settlement_id', id).eq('org_id', org.id),
    sb.from('manual_adjustments').select('amount,reason,status').eq('settlement_id', id).eq('org_id', org.id),
    sb.from('settlement_approvals').select('step,decision,comment,decided_at').eq('settlement_id', id).eq('org_id', org.id).order('id'),
    people(ctx),
  ])
  const cur = s.currency as string
  const phIds = [...new Set((sl ?? []).map(l => l.pharmacy_id))]
  const { data: phs } = phIds.length ? await sb.from('pharmacies').select('id,registered_name').in('id', phIds) : { data: [] as Row[] }
  const advIds = (apps ?? []).map(a => a.advance_id)
  const { data: advs } = advIds.length ? await sb.from('advances').select('id,reference,paid_on').in('id', advIds) : { data: [] as Row[] }
  const per = new Map<string, { gross: number; returns: number; eligible: number }>()
  for (const l of sl ?? []) { const p = per.get(l.pharmacy_id) ?? { gross: 0, returns: 0, eligible: 0 }; p.gross += n(l.gross); p.returns += n(l.returns); p.eligible += n(l.eligible); per.set(l.pharmacy_id, p) }
  const approvedAdj = (adjs ?? []).filter(a => a.status === 'approved').reduce((t, a) => t + n(a.amount), 0)
  const last = (step: string) => [...(appr ?? [])].reverse().find(a => a.step === step && (!s.submitted_at || a.decided_at >= s.submitted_at))
  const asm = last('asm'), mr = last('mr')
  const pendingNames: string[] = []
  if (s.status === 'pending_verification') {
    if (asm?.decision !== 'approved') pendingNames.push(nameOf(team, doc?.asm_user_id))
    if (mrLoginOn(ctx.org) && mr?.decision !== 'approved') pendingNames.push(nameOf(team, doc?.mr_user_id))
  }
  const isMaker = s.created_by === user.id
  let next: string
  switch (s.status) {
    case 'draft': next = 'Next: Sales Operations reviews the figures and submits it to the ASM' + (mrLoginOn(ctx.org) ? ' and MR.' : '.'); break
    case 'pending_verification': next = `Next: ${pendingNames.join(' and ') || 'the ASM'} must confirm the business (or report a discrepancy).`; break
    case 'verified': next = `Next: someone who did not create it must approve it.${isMaker ? ' The signed-in person created it, so they cannot approve it themselves.' : ''}`; break
    case 'approved': next = s.authorised_by ? `Next: payment was authorised by ${nameOf(team, s.authorised_by)}; the payment now has to be recorded with a reference.` : 'Next: a third person (not the creator, not the approver) authorises the payment, then it is recorded.'; break
    case 'on_hold': next = `On hold: ${s.hold_reason ?? 'no reason recorded'}. An approver or compliance officer releases it.`; break
    case 'paid': next = `Paid on ${s.paid_on} by ${s.payment_mode}, reference ${s.payment_reference}.`; break
    default: next = 'This settlement is void.'
  }
  const sf: SettlementFacts = {
    doctor: doc?.name ?? 'the doctor', periodFrom: day(s.period_start), periodTo: day(s.period_end), status: s.status, currency: cur,
    eligible: n(s.eligible_business), percentage: n(s.percentage), entitlement: n(s.entitlement), advances: n(s.advances_applied), other: n(s.other_deductions), adjustments: approvedAdj, payable: n(s.payable),
    ruleBase: rule?.business_base ?? '', creditNotesDeducted: rule?.credit_notes_deducted ?? null, commitmentVersion: com?.version ?? null, ruleVersion: rule?.version ?? null,
  }
  const fmt = (v: number) => money(v, cur)
  const facts = `SETTLEMENT for ${sf.doctor} (${doc?.code}), ${sf.periodFrom} to ${sf.periodTo}. Status: ${s.status} (${statusText(s.status)}). Currency ${cur}.
Eligible business ${fmt(sf.eligible)}. Commitment v${sf.commitmentVersion}: ${sf.percentage}%. Entitlement ${fmt(sf.entitlement)}. Advances deducted ${fmt(sf.advances)}. Other deductions ${fmt(sf.other)}. Approved manual adjustments ${fmt(approvedAdj)}. Payable ${fmt(sf.payable)}.
RULE v${sf.ruleVersion}: business base ${sf.ruleBase}${sf.ruleBase === 'net' ? (sf.creditNotesDeducted ? ', credit notes deducted' : ', credit notes not deducted') : ''}.
BY CHEMIST: ${[...per].map(([pid, p]) => `${phs?.find(x => x.id === pid)?.registered_name ?? pid.slice(0, 8)}: invoiced ${fmt(p.gross)}, returns/credit notes ${fmt(p.returns)}, eligible ${fmt(p.eligible)}`).join('; ') || 'no lines'}
ADVANCES DEDUCTED: ${(apps ?? []).map(a => { const v = advs?.find(x => x.id === a.advance_id); return `${fmt(n(a.amount))} (ref ${v?.reference}, paid ${v?.paid_on})` }).join('; ') || 'none'}
MANUAL ADJUSTMENTS: ${(adjs ?? []).map(a => `${fmt(n(a.amount))} ${a.status}: ${a.reason}`).join('; ') || 'none'}
VERIFICATION: ASM ${nameOf(team, doc?.asm_user_id)} ${asm?.decision ?? 'not yet'}${asm?.comment ? ` ("${clip(asm.comment, 120)}")` : ''}${mrLoginOn(ctx.org) ? `; MR ${nameOf(team, doc?.mr_user_id)} ${mr?.decision ?? 'not yet'}${mr?.comment ? ` ("${clip(mr.comment, 120)}")` : ''}` : ''}.
${next}`
  return { s, sf, facts, next, pendingNames, doctor: sf.doctor, period: `${sf.periodFrom} to ${sf.periodTo}`, fmt }
}

/* ------------------------------------------------------------------ the single entry point */

export async function assist(ctx: OrgCtx, input: AssistInput): Promise<AssistResult> {
  if (!can(ctx, 'ai.use')) return { ok: false, text: '', cards: [], error: 'You do not have permission to use the assistant (ai.use).' }
  const busyP = tooBusy(ctx)   // checked at the same time as the facts are gathered, not before
  const TOO_MANY = { ok: false, text: '', cards: [], error: 'Too many requests in a minute. Please wait a few seconds.' }
  if (input.mode !== 'chat' && await busyP) return TOO_MANY
  const cur = ctx.org.reporting_currency as string

  /* ---- chat ---- */
  if (input.mode === 'chat') {
    const q = clip((input.question ?? '').trim(), 600)
    if (!q) return { ok: false, text: '', cards: [], error: 'Type a question first.' }
    const t0 = Date.now()
    const { facts, links, waiting } = await chatFacts(ctx, q, waitingFor(ctx))
    if (await busyP) return TOO_MANY
    const t1 = Date.now()
    const t = topics(q)
    const hist = (input.history ?? []).slice(-6).map(m => ({ role: m.role, content: clip(String(m.content ?? ''), 1500) }) as ChatMessage)
    const r = await model(ctx, 'chat', `${SYSTEM_PROMPT}\n\n${PROCESS_HELP}\n\nFACTS\n${facts}`, [...hist, { role: 'user', content: q }])
    const ms = { facts: t1 - t0, model: Date.now() - t1, total: Date.now() - t0 }
    console.log(`assistant.chat facts=${ms.facts}ms model=${ms.model}ms model_used=${r.model ?? 'none'} tried=${r.trail.length}`)
    await audit(ctx, 'chat', { question: clip(q, 200), model: r.model ?? null, ok: r.ok, ms })
    const cards = [...(t.waiting ? waiting : []), ...links]
    if (!r.ok) return { ok: true, degraded: true, text: NO_AI + (waiting.length ? ' What is waiting for you is listed below.' : ' Nothing is waiting for you.'), cards: waiting.length ? waiting : cards, ms }
    return { ok: true, text: r.text ?? '', cards, model: r.model, ms }
  }

  /* ---- everything below is tied to one record ---- */
  if (input.mode === 'explain' || input.mode === 'reminder') {
    if (!input.id) return { ok: false, text: '', cards: [], error: 'Missing settlement.' }
    const c = await settlementContext(ctx, input.id)
    if (!c) return { ok: false, text: '', cards: [], error: 'Settlement not found.' }
    if (input.mode === 'explain') {
      const r = await model(ctx, 'explain', `${SYSTEM_PROMPT}\n\nFACTS\n${c.facts}`, [{ role: 'user', content: 'Explain to a finance user how this payable was worked out, step by step with the actual numbers, then say what happens next and who must act. Under 140 words.' }])
      await audit(ctx, 'explain', { settlement: input.id, model: r.model ?? null, ok: r.ok })
      if (!r.ok) return { ok: true, degraded: true, text: explainSettlementText(c.sf, c.fmt) + '\n' + c.next, cards: [] }
      return { ok: true, text: r.text ?? '', cards: [], model: r.model }
    }
    // reminder
    const stage = c.s.status === 'pending_verification' ? 'waiting for your confirmation of the business' : c.s.status === 'verified' ? 'waiting for approval' : c.s.status === 'approved' && !c.s.authorised_by ? 'waiting for payment authorisation' : c.s.status === 'approved' ? 'waiting for the payment to be recorded' : statusText(c.s.status)
    const who = c.pendingNames.length ? c.pendingNames : []
    if (['paid', 'void', 'draft'].includes(c.s.status)) return { ok: true, text: `No reminder is needed: this settlement is ${statusText(c.s.status)}.`, cards: [] }
    const r = await model(ctx, 'reminder', `${SYSTEM_PROMPT}\n\nFACTS\n${c.facts}\nPEOPLE TO REMIND: ${who.join(', ') || 'the approvers / finance team'}`, [{ role: 'user', content: 'Draft a short, polite reminder message to the people who need to act on this settlement. Ready to send. Do not include the amount.' }])
    await audit(ctx, 'reminder', { settlement: input.id, model: r.model ?? null, ok: r.ok })
    if (!r.ok) return { ok: true, degraded: true, text: reminderFallback(who, c.doctor, c.period, stage), cards: [] }
    return { ok: true, text: r.text ?? '', cards: [], model: r.model }
  }

  /* ---- suggest a match for one exception ---- */
  if (input.mode === 'match') {
    if (!input.id) return { ok: false, text: '', cards: [], error: 'Missing exception.' }
    const { sb, org } = ctx
    const { data: ex } = await sb.from('match_exceptions').select('id,line_id,kind,detail,confidence,status').eq('id', input.id).eq('org_id', org.id).maybeSingle()
    if (!ex || !ex.line_id) return { ok: false, text: '', cards: [], error: 'This exception has no statement line to match.' }
    const [{ data: line }, { data: phs }, { data: als }] = await Promise.all([
      sb.from('statement_lines').select('invoice_ref,pharmacy_name_raw,pharmacy_tax_id_raw,value').eq('id', ex.line_id).maybeSingle(),
      sb.from('pharmacies').select('id,code,registered_name,trading_name,tax_id').eq('org_id', org.id).eq('active', true).limit(5000),
      sb.from('pharmacy_aliases').select('pharmacy_id,alias').eq('org_id', org.id).limit(10000),
    ])
    if (!line) return { ok: false, text: '', cards: [], error: 'Statement line not found.' }
    const cands = rankCandidates(line.pharmacy_name_raw, line.pharmacy_tax_id_raw, phs ?? [], als ?? [], 3)
    if (!cands.length) return { ok: true, text: 'No registered chemist looks close to this name. It may be a chemist that is not registered yet: add it under Chemists first, or exclude the line with a reason if it is not a chemist sale.', cards: [], candidates: [] }
    const facts = `STATEMENT LINE: name "${line.pharmacy_name_raw}", tax ID ${line.pharmacy_tax_id_raw || 'none'}, invoice ${line.invoice_ref}, value ${money(line.value, cur)}.
WHY IT WAS FLAGGED: ${ex.kind}. ${ex.detail ?? ''}
CANDIDATES (ranked by code, similarity out of 100):\n${cands.map((c, i) => `${i + 1}. ${c.name} (${c.code}) score ${c.score}: ${c.why}`).join('\n')}`
    const r = await model(ctx, 'match', `${SYSTEM_PROMPT}\n\nFACTS\n${facts}`, [{ role: 'user', content: 'In at most three short lines starting with "- ", say which candidate looks most likely and why, and flag any risk such as near-identical names or a differing tax ID. End by saying a person must confirm.' }])
    await audit(ctx, 'match', { exception: input.id, model: r.model ?? null, ok: r.ok })
    const text = r.ok ? (r.text ?? '') : `Best candidate: ${cands[0].name} (${cands[0].code}), ${cands[0].score}% similar. ${cands[0].why}. A person must confirm before assigning.`
    return { ok: true, degraded: !r.ok, text, cards: [], candidates: cands, model: r.model }
  }

  /* ---- monthly summary ---- */
  if (input.mode === 'summary') {
    if (!can(ctx, 'settlements.view')) return { ok: false, text: '', cards: [], error: 'You need access to settlements to summarise a month.' }
    const { sb, org } = ctx
    const m = monthRange(input.month)
    const fmt = (v: unknown) => money(v as number, cur)
    const [rep, { data: paid }, { count: openEx }] = await Promise.all([
      loadReport(ctx, m.from, m.to, true),
      sb.from('settlements').select('doctor_id,payable,paid_on,payment_mode').eq('org_id', org.id).eq('status', 'paid').gte('paid_on', m.from).lte('paid_on', m.to).limit(60),
      can(ctx, 'exceptions.view') ? sb.from('match_exceptions').select('id', { count: 'exact', head: true }).eq('org_id', org.id).eq('status', 'open') : Promise.resolve({ count: null }),
    ])
    const nm = (id: string) => rep.doctors.find(d => d.doctor_id === id)?.name ?? 'a doctor'
    const facts = `MONTH: ${m.label} (settlements whose period falls inside the month).
Counts: draft ${rep.counts.draft}, awaiting ASM/MR ${rep.counts.pendingVerification}, awaiting approval ${rep.counts.pendingApproval}, awaiting payment ${rep.counts.pendingPayment}, on hold ${rep.counts.onHold}, paid ${rep.counts.paid}.
Totals: eligible business ${fmt(rep.totals.eligible)}, entitlement ${fmt(rep.totals.entitlement)}, advances deducted ${fmt(rep.totals.advancesDeducted)}, payable ${fmt(rep.totals.payable)}.
Top doctors by eligible business: ${rep.doctors.slice(0, 5).map(d => `${d.name} ${fmt(d.eligible)} (payable ${fmt(d.payable)})`).join('; ') || 'none'}.
Distributor business in the month: ${(rep.distributors ?? []).map(d => `${d.name} net ${fmt(d.net)}, not yet matched ${fmt(d.unmatched)}`).join('; ') || 'no statement data visible'}.
Payments recorded in the month: ${(paid ?? []).map(p => `${nm(p.doctor_id)} ${fmt(p.payable)} on ${p.paid_on} by ${p.payment_mode}`).join('; ') || 'none'}.
Open matching exceptions right now: ${openEx ?? 'not visible'}.
Advances still to be deducted (all time): ${rep.balances.slice(0, 5).map(b => `${b.name} ${fmt(b.remaining)}`).join('; ') || 'none'}.`
    const r = await model(ctx, 'summary', `${SYSTEM_PROMPT}\n\nFACTS\n${facts}`, [{ role: 'user', content: `Write a management summary for ${m.label}: one short paragraph, then up to four lines starting with "- " for things to watch (open exceptions, items stuck in a stage, unmatched distributor value, large advance balances). Use only the facts.` }])
    await audit(ctx, 'summary', { month: m.ym, model: r.model ?? null, ok: r.ok })
    const fallback = `${m.label}: eligible business ${fmt(rep.totals.eligible)}, entitlement ${fmt(rep.totals.entitlement)}, payable ${fmt(rep.totals.payable)}. ${rep.counts.paid} paid, ${rep.counts.pendingPayment} awaiting payment, ${rep.counts.pendingApproval} awaiting approval, ${rep.counts.pendingVerification} awaiting ASM/MR, ${rep.counts.onHold} on hold.${openEx ? ` ${openEx} matching exceptions are still open.` : ''}`
    return { ok: true, degraded: !r.ok, text: r.ok ? (r.text ?? '') : fallback, cards: [], model: r.model }
  }
  return { ok: false, text: '', cards: [], error: 'Unknown request.' }
}

