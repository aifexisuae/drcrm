import type { SupabaseClient } from '@supabase/supabase-js'

/** Workflow steps an organisation can configure. The database is the source of truth; this mirrors it for screens and server actions. */
export type StepKey = 'commitment' | 'mapping' | 'advance' | 'rule' | 'pack' | 'adjustment' | 'mr' | 'asm' | 'settlement' | 'payment'
export type StepDef = { hidden?: boolean; key: StepKey; label: string; perm: string; amount?: string; single?: boolean; locked?: boolean; selfDefault?: boolean; help: string }

export const STEPS: StepDef[] = [
  { key: 'commitment', label: 'Doctor commitment', perm: 'commitments.approve', help: 'A new commitment percentage for a doctor' },
  { key: 'mapping', label: 'Doctor–chemist mapping', perm: 'mappings.approve', help: 'Which chemists count towards a doctor' },
  { key: 'advance', label: 'Doctor advance', perm: 'advances.approve', amount: 'advance amount', help: 'An advance paid to a doctor, before it can be deducted' },
  { key: 'rule', label: 'Business rule version', perm: 'rules.approve', help: 'A new version of the calculation rules' },
  { hidden: true, key: 'pack', label: 'Country rule pack', perm: 'compliance.approve', help: 'The compliance pack for a country' },
  { key: 'adjustment', label: 'Settlement adjustment', perm: 'settlements.approve', amount: 'adjustment amount', help: 'A manual deduction or addition on a draft settlement' },
  { key: 'mr', label: 'MR verification', perm: 'settlements.verify_mr', amount: 'payable amount', single: true, selfDefault: true, help: 'The medical representative confirms the business' },
  { key: 'asm', label: 'ASM verification', perm: 'settlements.verify_asm', amount: 'payable amount', single: true, selfDefault: true, help: 'The area sales manager confirms the business' },
  { key: 'settlement', label: 'Settlement approval', perm: 'settlements.approve', amount: 'payable amount', help: 'Approving a verified settlement for payment' },
  { key: 'payment', label: 'Payment authorisation', perm: 'settlements.authorise_payment', single: true, locked: true, help: 'Always a third person: never the maker or the approver' },
]

/**
 * MR approval is off: a medical representative is a plain record with no login. It comes back only when an organisation's
 * `mr_login_approval` switch is on (the database ignores the MR step otherwise) and an MR is linked to a login user.
 */
export const mrLoginOn = (org: { mr_login_approval?: boolean | null } | null | undefined) => org?.mr_login_approval === true

export type Setting = { step: StepKey; enabled: boolean; approvals_required: number; approver_role_id: string | null; allow_self_approval: boolean; threshold_amount: number }

export const PRESETS: Record<'strict' | 'standard' | 'lean', Record<StepKey, Partial<Setting>>> = {
  strict: Object.fromEntries(STEPS.map(s => [s.key, { enabled: true, approvals_required: s.single ? 1 : 2, allow_self_approval: false, threshold_amount: 0 }])) as never,
  standard: Object.fromEntries(STEPS.map(s => [s.key, { enabled: true, approvals_required: 1, allow_self_approval: !!s.selfDefault, threshold_amount: 0 }])) as never,
  lean: Object.fromEntries(STEPS.map(s => [s.key, {
    enabled: !['commitment', 'adjustment', 'mr'].includes(s.key), approvals_required: 1, allow_self_approval: !!s.selfDefault,
    threshold_amount: s.key === 'advance' ? 50000 : 0,
  }])) as never,
}

export function defaultSetting(step: StepKey): Setting {
  const d = STEPS.find(s => s.key === step)!
  return { step, enabled: true, approvals_required: 1, approver_role_id: null, allow_self_approval: !!d.selfDefault, threshold_amount: 0 }
}

export async function loadSettings(sb: SupabaseClient, orgId: string): Promise<Record<StepKey, Setting>> {
  const [{ data }, { data: o }] = await Promise.all([
    sb.from('org_workflow_settings').select('step,enabled,approvals_required,approver_role_id,allow_self_approval,threshold_amount').eq('org_id', orgId),
    sb.from('organizations').select('mr_login_approval').eq('id', orgId).maybeSingle(),   // column missing before migration 69: error, treated as off
  ])
  const out = Object.fromEntries(STEPS.map(s => [s.key, defaultSetting(s.key)])) as Record<StepKey, Setting>
  for (const r of data ?? []) out[r.step as StepKey] = { ...r, threshold_amount: Number(r.threshold_amount) } as Setting
  if (!mrLoginOn(o as { mr_login_approval?: boolean } | null)) out.mr = { ...out.mr, enabled: false }
  return out
}

/** Does this person need a second pair of eyes at all, ignoring amount thresholds? Used to decide bulk-approval behaviour. */
export const maySelfApprove = (s: Setting) => !s.enabled || s.allow_self_approval

/**
 * Asks the database to check the organisation's rule for this step and, where more than one approval is needed, to record this person's.
 * Returns done=true when the status may now be changed. Throws a readable Error when the rule refuses.
 */
export async function approveStep(sb: SupabaseClient, orgId: string, step: StepKey, id: string): Promise<{ done: boolean; have: number; need: number }> {
  const { data, error } = await sb.rpc('workflow_approve_step', { p_org: orgId, p_step: step, p_entity: id })
  if (error) throw new Error(error.message.replace(/^new row .*?check constraint/i, 'Maker-checker check constraint'))
  return data as { done: boolean; have: number; need: number }
}

export const waitingMessage = (r: { have: number; need: number }) =>
  `Your approval is recorded (${r.have} of ${r.need}). ${r.need - r.have} more ${r.need - r.have === 1 ? 'person' : 'people'} must approve before it takes effect.`

/** Bulk version: returns the ids that now have all the approvals they need. */
export async function approveMany(sb: SupabaseClient, orgId: string, step: StepKey, ids: string[]): Promise<Set<string>> {
  const done = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.rpc('workflow_approve_many', { p_org: orgId, p_step: step, p_ids: ids.slice(i, i + 200) })
    if (error) throw new Error(error.message)
    for (const x of (data ?? []) as string[]) done.add(x)
  }
  return done
}

/** True when this step needs approving. False when the organisation has not ticked it (or the amount is under its threshold): the record can then take effect at once. If in doubt, true. */
export async function needsApproval(sb: SupabaseClient, orgId: string, step: StepKey, id: string): Promise<boolean> {
  const { data, error } = await sb.rpc('workflow_applies', { p_org: orgId, p_step: step, p_entity: id })
  return error ? true : data !== false
}
