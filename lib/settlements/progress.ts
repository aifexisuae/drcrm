// Where a settlement stands in its approval chain, for the settlements list. Pure: no database, so it is easy to test.

export type StepState = 'done' | 'wait' | 'bad' | 'todo'
export type Step = { key: 'asm' | 'mr' | 'approved' | 'authorised' | 'paid'; label: string; state: StepState }
export type Progress = { steps: Step[]; message: string; tone: 'muted' | 'wait' | 'done' | 'bad' }

export type SettlementIn = { status: string; submitted_at: string | null; approved_by: string | null; authorised_by: string | null; paid_on: string | null; payment_mode: string | null }
export type ApprovalIn = { step: string; decision: string; decided_at: string }
export type Names = { asm: string; mr: string; approver: string; authoriser: string }

/** The ASM and MR steps only exist when the organisation requires them (Workflow settings). */
export function approvalProgress(s: SettlementIn, approvals: ApprovalIn[], need: { asm: boolean; mr: boolean }, names: Names, fmtDay: (d: string) => string = d => d): Progress {
  const since = s.submitted_at ?? ''
  const latest = (step: string) => approvals.filter(a => a.step === step && (!since || a.decided_at >= since)).sort((a, b) => a.decided_at.localeCompare(b.decided_at)).pop()
  const past = ['verified', 'approved', 'paid'].includes(s.status) || (s.status === 'on_hold' && !!s.approved_by)
  const inactive = s.status === 'void'

  const verifyState = (step: 'asm' | 'mr'): StepState => {
    const d = latest(step)
    if (inactive) return 'todo'
    if (d?.decision === 'approved' || past) return 'done'
    if (s.status === 'draft' && d && d.decision !== 'approved') return 'bad'
    if (s.status === 'pending_verification') return 'wait'
    return 'todo'
  }
  const steps: Step[] = []
  if (need.asm) steps.push({ key: 'asm', label: 'ASM', state: verifyState('asm') })
  if (need.mr) steps.push({ key: 'mr', label: 'MR', state: verifyState('mr') })
  const approvedDone = !!s.approved_by || ['approved', 'paid'].includes(s.status)
  steps.push({ key: 'approved', label: 'Approved', state: inactive ? 'todo' : approvedDone ? 'done' : s.status === 'verified' ? 'wait' : 'todo' })
  steps.push({ key: 'authorised', label: 'Payment authorised', state: inactive ? 'todo' : s.authorised_by || s.status === 'paid' ? 'done' : s.status === 'approved' ? 'wait' : 'todo' })
  steps.push({ key: 'paid', label: 'Paid', state: s.status === 'paid' ? 'done' : s.status === 'approved' && s.authorised_by ? 'wait' : 'todo' })

  const bad = steps.find(x => x.state === 'bad')
  let message = '', tone: Progress['tone'] = 'muted'
  if (s.status === 'void') message = 'Void'
  else if (s.status === 'on_hold') { message = 'On hold'; tone = 'bad' }
  else if (bad) { message = `${bad.label} did not confirm. Returned to draft`; tone = 'bad' }
  else if (s.status === 'draft') message = 'Not submitted yet'
  else if (s.status === 'pending_verification') {
    const w = steps.filter(x => (x.key === 'asm' || x.key === 'mr') && x.state === 'wait').map(x => `${x.label} (${x.key === 'asm' ? names.asm : names.mr})`)
    const d = steps.filter(x => (x.key === 'asm' || x.key === 'mr') && x.state === 'done').map(x => x.label)
    message = (d.length ? `${d.join(' and ')} confirmed · ` : '') + (w.length ? `waiting for ${w.join(' and ')}` : 'waiting for confirmation')
    tone = 'wait'
  }
  else if (s.status === 'verified') { message = (need.asm || need.mr ? 'Verified · ' : '') + 'waiting for approval'; tone = 'wait' }
  else if (s.status === 'approved' && !s.authorised_by) { message = `Approved by ${names.approver} · waiting for payment authorisation`; tone = 'wait' }
  else if (s.status === 'approved') { message = `Authorised by ${names.authoriser} · waiting for payment`; tone = 'wait' }
  else if (s.status === 'paid') { message = `Paid${s.paid_on ? ' ' + fmtDay(s.paid_on) : ''}${s.payment_mode ? ' · ' + s.payment_mode : ''}`; tone = 'done' }
  return { steps, message, tone }
}
