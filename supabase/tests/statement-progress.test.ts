import { describe, it, expect } from 'vitest'
import { statementProgress, duration, type ProgressInput } from '../../lib/statements/progress'

const base: ProgressInput = {
  file: { status: 'needs_review', filed: 'review', created_at: '2026-11-12T09:14:00Z', row_count: 1284, error: null },
  attempt: { status: 'succeeded', started_at: '2026-11-12T09:14:30Z', finished_at: '2026-11-12T09:16:34Z', source: 'upload', trigger_label: null, exceptions_published: 20, error: null },
  uploadedBy: 'Ravi', triggeredBy: 'Ravi', context: 'Medico · Nov 2026',
  saved: { withChemist: 1201, floating: 63, noProduct: 0 }, heldBack: 20, canResolve: true,
}
const state = (p: ReturnType<typeof statementProgress>) => p.stages.map(s => s.state)

describe('statement progress', () => {
  it('has six stages in the order of the real process', () => {
    expect(statementProgress(base).stages.map(s => s.label)).toEqual(['Uploaded', 'Read', 'Checked', 'Saved to sales ledger', 'Exceptions resolved', 'Complete'])
  })
  it('with exceptions waiting: the ledger is saved, exceptions are the current step', () => {
    const p = statementProgress(base)
    expect(state(p)).toEqual(['done', 'done', 'done', 'done', 'current', 'todo'])
    expect(p.currentIndex).toBe(4)
    expect(p.next).toBe('Resolve 20 exceptions')
    expect(p.stages[3].detail).toBe('1,264 saved (1,201 with chemist, 63 floating) · 20 held back')
    expect(p.stages[4].detail).toBe('0 of 20 decided')
    expect(p.stages[1].detail).toBe('1,284 rows · took 2 min 4 s')
  })
  it('counts decided exceptions from what was published and what is still open', () => {
    expect(statementProgress({ ...base, heldBack: 5 }).stages[4].detail).toBe('15 of 20 decided')
  })
  it('everything decided: complete', () => {
    const p = statementProgress({ ...base, heldBack: 0, file: { ...base.file, status: 'extracted', filed: 'processed' } })
    expect(state(p)).toEqual(['done', 'done', 'done', 'done', 'done', 'done'])
    expect(p.next).toMatch(/complete/i); expect(p.stages[5].detail).toBe('Filed as processed')
  })
  it('a failed import stops at Read and shows the reason; later stages are not started', () => {
    const p = statementProgress({ ...base, file: { ...base.file, status: 'failed', row_count: null, error: 'No rows found' }, heldBack: 0, saved: { withChemist: 0, floating: 0, noProduct: 0 } })
    expect(state(p)).toEqual(['done', 'failed', 'todo', 'todo', 'todo', 'todo'])
    expect(p.failed).toBe(true); expect(p.stages[1].detail).toBe('No rows found'); expect(p.currentIndex).toBe(1)
  })
  it('processing: Read is in progress', () => {
    const p = statementProgress({ ...base, file: { ...base.file, status: 'processing', row_count: null }, attempt: { ...base.attempt!, status: 'processing', finished_at: null }, heldBack: 0, saved: { withChemist: 0, floating: 0, noProduct: 0 } })
    expect(state(p).slice(0, 3)).toEqual(['done', 'current', 'todo'])
  })
  it('uploaded but not read yet: next step is to extract', () => {
    const p = statementProgress({ ...base, file: { ...base.file, status: 'uploaded', row_count: null }, attempt: null, heldBack: 0, saved: { withChemist: 0, floating: 0, noProduct: 0 } })
    expect(p.next).toBe('Extract the statement'); expect(p.currentIndex).toBe(1)
  })
  it('a warning raised while reading shows on the Checked stage', () => {
    const p = statementProgress({ ...base, file: { ...base.file, error: 'Rows total 10,000 but the statement prints 12,000' } })
    expect(p.stages[2]).toMatchObject({ state: 'warn', detail: 'Rows total 10,000 but the statement prints 12,000' })
  })
  it('someone without exceptions access is told who can resolve, not given a dead link', () => {
    expect(statementProgress({ ...base, canResolve: false }).next).toMatch(/waiting for someone with exceptions access/)
  })
  it('formats durations', () => {
    expect(duration('2026-11-12T09:00:00Z', '2026-11-12T09:00:20Z')).toBe('20 seconds')
    expect(duration('2026-11-12T09:00:00Z', '2026-11-12T10:05:00Z')).toBe('1 h 5 min')
    expect(duration('2026-11-12T09:00:00Z', null)).toBeNull()
  })
})
