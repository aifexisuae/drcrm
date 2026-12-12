import type { SupabaseClient } from '@supabase/supabase-js'
import type { Setting, StepKey } from '@/lib/workflow'

export type InboxKind = 'settlement_verify' | 'settlement_approve' | 'settlement_pay' | 'commitment' | 'advance' | 'mapping' | 'rule' | 'adjustment'
export type InboxItem = {
  key: string; kind: InboxKind; id: string
  label: string          // what kind of approval ("Settlement approval")
  group: string          // filter tab ("Settlements")
  title: string          // doctor or item name
  detail: string         // one line of facts
  since: string          // ISO time it started waiting
  href: string           // path below /o/<slug>
  inline?: 'commitment' | 'advance'   // can be approved right from the inbox
  action: string         // button text for the "open" case
}

export const KIND_LABEL: Record<InboxKind, { label: string; group: string; action: string }> = {
  settlement_verify: { label: 'ASM / MR confirmation', group: 'Settlements', action: 'Open to confirm' },
  settlement_approve: { label: 'Settlement approval', group: 'Settlements', action: 'Open to review' },
  settlement_pay: { label: 'Payment authorisation', group: 'Settlements', action: 'Open to review' },
  commitment: { label: 'Doctor commitment', group: 'Commitments', action: 'Open' },
  advance: { label: 'Doctor advance', group: 'Advances', action: 'Open' },
  mapping: { label: 'Chemist mapping', group: 'Mappings', action: 'Open' },
  rule: { label: 'Business rule version', group: 'Rules', action: 'Open' },
  adjustment: { label: 'Settlement adjustment', group: 'Adjustments', action: 'Open to review' },
}

const money = (n: number | string | null, cur = 'INR') => `${cur} ${Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const ymd = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "Waiting 2 days", "Waiting 5 hours". */
export function waitingText(since: string, now = Date.now()): string {
  const h = Math.max(0, Math.floor((now - new Date(since).getTime()) / 3_600_000))
  if (h < 1) return 'Waiting less than an hour'
  if (h < 24) return `Waiting ${h} hour${h === 1 ? '' : 's'}`
  const d = Math.floor(h / 24)
  return `Waiting ${d} day${d === 1 ? '' : 's'}`
}
export const waitingDays = (since: string, now = Date.now()) => Math.floor((now - new Date(since).getTime()) / 86_400_000)

type Q = { sb: SupabaseClient; orgId: string; userId: string; perms: string[]; wf: Record<StepKey, Setting> }
const has = (q: Q, p: string) => q.perms.includes(p)
const selfOk = (q: Q, step: StepKey) => !q.wf[step].enabled || q.wf[step].allow_self_approval

/**
 * Everything that is waiting for this person to act on, oldest first.
 * The rules mirror the ones the database enforces, so nobody is shown something they cannot approve:
 * the maker never approves their own work (unless the organisation allows it), payment is authorised by a third person,
 * and ASM / MR confirm only the doctors they are assigned to.
 * `sb` may be the signed-in person's client (row security applies) or the server client (then org and user are filtered here).
 */
export async function loadInbox(q: Q): Promise<InboxItem[]> {
  const { sb, orgId, userId } = q
  const out: InboxItem[] = []
  const names = new Map<string, { name: string; code: string }>()
  const needNames = async (ids: string[]) => {
    const miss = [...new Set(ids)].filter(i => !names.has(i))
    for (let i = 0; i < miss.length; i += 200) {
      const { data } = await sb.from('doctors').select('id,name,code').eq('org_id', orgId).in('id', miss.slice(i, i + 200))
      for (const d of data ?? []) names.set(d.id, { name: d.name, code: d.code })
    }
  }
  const nm = (id: string) => { const d = names.get(id); return d ? `${d.name} (${d.code})` : 'Doctor' }
  const add = (kind: InboxKind, id: string, title: string, detail: string, since: string, href: string, inline?: 'commitment' | 'advance') =>
    out.push({ key: `${kind}:${id}`, kind, id, ...KIND_LABEL[kind], title, detail, since, href, inline })

  const wantVerify = (has(q, 'settlements.verify_asm') && q.wf.asm.enabled) || (has(q, 'settlements.verify_mr') && q.wf.mr.enabled)
  const [verify, approve, pay, coms, advs, maps, rules, adjs] = await Promise.all([
    wantVerify
      ? sb.from('settlements').select('id,doctor_id,period_start,period_end,payable,currency,submitted_at,created_at').eq('org_id', orgId).eq('status', 'pending_verification').limit(300)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'settlements.approve')
      ? sb.from('settlements').select('id,doctor_id,period_start,period_end,payable,currency,created_by,locked_at,created_at').eq('org_id', orgId).eq('status', 'verified').limit(300)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'settlements.authorise_payment')
      ? sb.from('settlements').select('id,doctor_id,period_start,period_end,payable,currency,created_by,approved_by,approved_at,created_at').eq('org_id', orgId).eq('status', 'approved').is('authorised_by', null).limit(300)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'commitments.approve')
      ? sb.from('commitments').select('id,doctor_id,percentage,start_date,created_by,created_at').eq('org_id', orgId).eq('status', 'pending').limit(300)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'advances.approve')
      ? sb.from('advances').select('id,doctor_id,amount,currency,entered_by,created_at').eq('org_id', orgId).eq('status', 'pending').limit(300)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'mappings.approve')
      ? sb.from('doctor_pharmacy_map').select('id,proposed_by,created_at').eq('org_id', orgId).eq('status', 'proposed').limit(2000)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'rules.approve')
      ? sb.from('rule_versions').select('id,version,created_by,created_at').eq('org_id', orgId).eq('status', 'pending').limit(50)
      : Promise.resolve({ data: [] as never[] }),
    has(q, 'settlements.approve')
      ? sb.from('manual_adjustments').select('id,settlement_id,amount,reason,proposed_by,created_at').eq('org_id', orgId).eq('status', 'pending').limit(200)
      : Promise.resolve({ data: [] as never[] }),
  ])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = (r: { data: unknown }) => ((r.data ?? []) as any[])

  // ASM / MR confirmations: only for the doctors this person is assigned to, and only a step they have not already confirmed since the last submit.
  let verifyRows = rows(verify)
  if (verifyRows.length) {
    const { data: docs } = await sb.from('doctors').select('id,asm_user_id,mr_user_id').eq('org_id', orgId).in('id', [...new Set(verifyRows.map(s => s.doctor_id as string))])
    const asg = new Map((docs ?? []).map(d => [d.id as string, d]))
    const { data: appr } = await sb.from('settlement_approvals').select('settlement_id,step,decision,decided_at').eq('org_id', orgId).in('settlement_id', verifyRows.map(s => s.id as string))
    verifyRows = verifyRows.filter(s => {
      const d = asg.get(s.doctor_id)
      const since = (s.submitted_at ?? s.created_at) as string
      const done = (step: string) => (appr ?? []).some(a => a.settlement_id === s.id && a.step === step && a.decision === 'approved' && a.decided_at >= since)
      const asmDue = d?.asm_user_id === userId && has(q, 'settlements.verify_asm') && q.wf.asm.enabled && !done('asm')
      const mrDue = d?.mr_user_id === userId && has(q, 'settlements.verify_mr') && q.wf.mr.enabled && !done('mr')
      return asmDue || mrDue
    })
  }
  const approveRows = rows(approve).filter(s => s.created_by !== userId || selfOk(q, 'settlement'))
  const payRows = rows(pay).filter(s => s.created_by !== userId && s.approved_by !== userId)
  const comRows = rows(coms).filter(c => c.created_by !== userId || selfOk(q, 'commitment'))
  const advRows = rows(advs).filter(a => a.entered_by !== userId || selfOk(q, 'advance'))
  const mapRows = rows(maps).filter(m => m.proposed_by !== userId)
  const ruleRows = rows(rules).filter(r => r.created_by !== userId || selfOk(q, 'rule'))
  const adjRows = rows(adjs).filter(a => a.proposed_by !== userId || selfOk(q, 'adjustment'))

  await needNames([...verifyRows, ...approveRows, ...payRows, ...comRows, ...advRows].map(r => r.doctor_id as string))
  const per = (s: { period_start: string; period_end: string }) => `${ymd(s.period_start)} to ${ymd(s.period_end)}`
  for (const s of verifyRows) add('settlement_verify', s.id, nm(s.doctor_id), `${per(s)} · Payable ${money(s.payable, s.currency)}`, s.submitted_at ?? s.created_at, `/settlements/${s.id}`)
  for (const s of approveRows) add('settlement_approve', s.id, nm(s.doctor_id), `${per(s)} · Payable ${money(s.payable, s.currency)} · Verified`, s.locked_at ?? s.created_at, `/settlements/${s.id}`)
  for (const s of payRows) add('settlement_pay', s.id, nm(s.doctor_id), `${per(s)} · Payable ${money(s.payable, s.currency)} · Approved`, s.approved_at ?? s.created_at, `/settlements/${s.id}`)
  for (const c of comRows) add('commitment', c.id, nm(c.doctor_id), `${Number(c.percentage)}% from ${ymd(c.start_date)}`, c.created_at, `/commitments?doctor=${c.doctor_id}`, 'commitment')
  for (const a of advRows) add('advance', a.id, nm(a.doctor_id), `Advance ${money(a.amount, a.currency)}`, a.created_at, '/advances', 'advance')
  if (mapRows.length) add('mapping', 'all', `${mapRows.length} chemist mapping${mapRows.length === 1 ? '' : 's'} proposed`, 'Chemists proposed for doctors, waiting for a second person', mapRows.map(m => m.created_at as string).sort()[0], '/pharmacies')
  for (const r of ruleRows) add('rule', r.id, `Business rules, version ${r.version}`, 'A new version of the calculation rules', r.created_at, '/rules')
  if (adjRows.length) {
    const { data: ss } = await sb.from('settlements').select('id,doctor_id').eq('org_id', orgId).in('id', [...new Set(adjRows.map(a => a.settlement_id as string))])
    await needNames((ss ?? []).map(s => s.doctor_id))
    const dOf = new Map((ss ?? []).map(s => [s.id as string, s.doctor_id as string]))
    for (const a of adjRows) add('adjustment', a.id, nm(dOf.get(a.settlement_id) ?? ''), `Adjustment ${money(a.amount)} · ${a.reason}`, a.created_at, `/settlements/${a.settlement_id}`)
  }
  return out.sort((a, b) => a.since.localeCompare(b.since))
}
