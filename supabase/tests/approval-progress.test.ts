import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { approvalProgress } from '../../lib/settlements/progress'

const names = { asm: 'ASM Two', mr: 'Ravi', approver: 'Anita', authoriser: 'Kiran' }
const base = { status: 'draft', submitted_at: null, approved_by: null, authorised_by: null, paid_on: null, payment_mode: null }
const both = { asm: true, mr: true }
const st = (p: ReturnType<typeof approvalProgress>) => p.steps.map(s => s.state).join(',')

describe('approval progress on the settlements list', () => {
  it('draft: nothing started', () => {
    const p = approvalProgress(base, [], both, names)
    expect(st(p)).toBe('todo,todo,todo,todo,todo'); expect(p.message).toBe('Not submitted yet')
  })
  it('awaiting ASM and MR: both waiting, named', () => {
    const p = approvalProgress({ ...base, status: 'pending_verification', submitted_at: '2026-12-10T00:00:00Z' }, [], both, names)
    expect(st(p)).toBe('wait,wait,todo,todo,todo'); expect(p.message).toBe('waiting for ASM (ASM Two) and MR (Ravi)')
  })
  it('ASM confirmed: only MR is waited for; an older decision from before the submit does not count', () => {
    const s = { ...base, status: 'pending_verification', submitted_at: '2026-12-10T00:00:00Z' }
    const p = approvalProgress(s, [{ step: 'asm', decision: 'approved', decided_at: '2026-12-11T00:00:00Z' }, { step: 'mr', decision: 'approved', decided_at: '2026-12-01T00:00:00Z' }], both, names)
    expect(st(p)).toBe('done,wait,todo,todo,todo'); expect(p.message).toBe('ASM confirmed · waiting for MR (Ravi)')
  })
  it('verified, approved, authorised, paid', () => {
    expect(st(approvalProgress({ ...base, status: 'verified' }, [], both, names))).toBe('done,done,wait,todo,todo')
    const a = approvalProgress({ ...base, status: 'approved', approved_by: 'u1' }, [], both, names)
    expect(st(a)).toBe('done,done,done,wait,todo'); expect(a.message).toBe('Approved by Anita · waiting for payment authorisation')
    const b = approvalProgress({ ...base, status: 'approved', approved_by: 'u1', authorised_by: 'u2' }, [], both, names)
    expect(st(b)).toBe('done,done,done,done,wait'); expect(b.message).toBe('Authorised by Kiran · waiting for payment')
    const c = approvalProgress({ ...base, status: 'paid', approved_by: 'u1', authorised_by: 'u2', paid_on: '2026-12-08', payment_mode: 'Bank transfer' }, [], both, names, d => '08 Dec 2026')
    expect(st(c)).toBe('done,done,done,done,done'); expect(c.message).toBe('Paid 08 Dec 2026 · Bank transfer'); expect(c.tone).toBe('done')
  })
  it('a discrepancy raised by the ASM shows as returned to draft', () => {
    const p = approvalProgress({ ...base, submitted_at: '2026-12-10T00:00:00Z' }, [{ step: 'asm', decision: 'discrepancy', decided_at: '2026-12-11T00:00:00Z' }], both, names)
    expect(st(p)).toBe('bad,todo,todo,todo,todo'); expect(p.message).toBe('ASM did not confirm. Returned to draft'); expect(p.tone).toBe('bad')
  })
  it('steps the organisation does not require are left out', () => {
    expect(approvalProgress({ ...base, status: 'verified' }, [], { asm: false, mr: false }, names).steps.map(s => s.key)).toEqual(['approved', 'authorised', 'paid'])
    expect(approvalProgress({ ...base, status: 'verified' }, [], { asm: true, mr: false }, names).steps.map(s => s.key)).toEqual(['asm', 'approved', 'authorised', 'paid'])
  })
  it('on hold and void', () => {
    expect(approvalProgress({ ...base, status: 'on_hold', approved_by: 'u1' }, [], both, names).message).toBe('On hold')
    const v = approvalProgress({ ...base, status: 'void', approved_by: 'u1' }, [], both, names)
    expect(st(v)).toBe('todo,todo,todo,todo,todo'); expect(v.message).toBe('Void')
  })
  it('each step carries who and when, for the timeline', () => {
    const p = approvalProgress({ ...base, status: 'approved', submitted_at: '2026-12-10T00:00:00Z', approved_by: 'u1', approved_at: '2026-12-12T08:00:00Z' },
      [{ step: 'asm', decision: 'approved', decided_at: '2026-12-11T09:00:00Z' }], { asm: true, mr: false }, names, d => d)
    expect(p.doneCount).toBe(2)
    expect(p.steps.map(s => s.detail)).toEqual(['ASM Two · 2026-12-11', 'Anita · 2026-12-12', 'Waiting for a third person to authorise', ''])
  })
  it('submitting from the list keeps the scroll position', () => {
    const page = readFileSync('app/o/[slug]/settlements/page.tsx', 'utf8')
    expect(page).toContain('data-keep-scroll'); expect(page).toContain('<KeepScroll />')
    expect(readFileSync('components/KeepScroll.tsx', 'utf8')).toContain('sessionStorage')
  })
  it('the list shows the column', () => {
    const page = readFileSync('app/o/[slug]/settlements/page.tsx', 'utf8')
    expect(page).toContain('className="apv-row"'); expect(page).toContain('<ApprovalProgress p={progressOf(r)}>')
    expect(page).toContain("r.status === 'draft'"); expect(page).toContain('name="from" value="list"')
    expect(readFileSync('app/o/[slug]/settlements/actions.ts', 'utf8')).toContain("fd.get('from') === 'list'")
  })
})
