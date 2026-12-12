import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolvePeriod, fyStartMonth } from '../../lib/cockpit/period'
import { readiness, type ReadyInput } from '../../lib/cockpit/readiness'

describe('cockpit period', () => {
  it('defaults to the current month', () => {
    const p = resolvePeriod({}, '2026-12-12', 'IN')
    expect([p.key, p.from, p.to, p.month, p.isDefault, p.qs]).toEqual(['month', '2026-12-01', '2026-12-31', '2026-12', true, ''])
    expect(p.label).toBe('December 2026')
  })
  it('previous month crosses the year and handles short months', () => {
    expect(resolvePeriod({ p: 'prev' }, '2027-01-15', 'IN')).toMatchObject({ from: '2026-12-01', to: '2026-12-31', month: '2026-12', qs: 'p=prev' })
    expect(resolvePeriod({ p: 'prev' }, '2028-03-05', 'IN')).toMatchObject({ from: '2028-02-01', to: '2028-02-29' })
  })
  it('financial year starts in April for India and in January elsewhere', () => {
    expect(fyStartMonth('IN')).toBe(4); expect(fyStartMonth('AE')).toBe(1)
    expect(resolvePeriod({ p: 'fy' }, '2026-12-12', 'IN')).toMatchObject({ from: '2026-04-01', to: '2027-03-31', month: null })
    expect(resolvePeriod({ p: 'fy' }, '2026-02-12', 'IN')).toMatchObject({ from: '2025-04-01', to: '2026-03-31' })
    expect(resolvePeriod({ p: 'fy' }, '2026-12-12', 'AE')).toMatchObject({ from: '2026-01-01', to: '2026-12-31' })
  })
  it('a custom range must be real dates in order; anything else falls back to the current month', () => {
    expect(resolvePeriod({ p: 'custom', from: '2026-10-05', to: '2026-11-20' }, '2026-12-12', 'IN')).toMatchObject({ key: 'custom', from: '2026-10-05', to: '2026-11-20', qs: 'p=custom&from=2026-10-05&to=2026-11-20', isDefault: false })
    for (const bad of [{ from: '2026-11-20', to: '2026-10-05' }, { from: '2026-02-30', to: '2026-03-01' }, { from: 'x', to: 'y' }, {}])
      expect(resolvePeriod({ p: 'custom', ...bad }, '2026-12-12', 'IN')).toMatchObject({ key: 'month', from: '2026-12-01' })
    expect(resolvePeriod({ p: 'nonsense' }, '2026-12-12', 'IN').key).toBe('month')
  })
  it('a custom range that is exactly one month counts as that month for the sales ledger link', () => {
    expect(resolvePeriod({ p: 'custom', from: '2026-11-01', to: '2026-11-30' }, '2026-12-12', 'IN').month).toBe('2026-11')
  })
})

const ok: ReadyInput = { expected: 10, received: 10, filesTotal: 10, filesExtracted: 10, matchedValue: 1000, unmatchedValue: 0, knownProductValue: 1000, noProductValue: 0, critical: 0, settlementsTotal: 4, settlementsMoving: 4 }
describe('readiness', () => {
  it('is ready only when every check is complete', () => {
    expect(readiness(ok)).toMatchObject({ ready: true, blockers: [] })
  })
  it.each([
    ['a missing statement', { received: 9 }], ['a file not extracted', { filesExtracted: 9 }], ['unmatched sales', { unmatchedValue: 1 }],
    ['a product not in the list', { noProductValue: 1 }], ['a critical exception', { critical: 1 }],
  ])('is never ready with %s', (_n, patch) => {
    const r = readiness({ ...ok, ...patch })
    expect(r.ready).toBe(false); expect(r.blockers.length).toBeGreaterThan(0)
  })
  it('is not ready when there is nothing at all, rather than looking complete', () => {
    expect(readiness({ ...ok, expected: 0, received: 0, filesTotal: 0, filesExtracted: 0 }).ready).toBe(false)
  })
  it('works out each percentage from the counts', () => {
    const rows = Object.fromEntries(readiness({ ...ok, received: 7, filesExtracted: 5, matchedValue: 900, unmatchedValue: 100 }).rows.map(r => [r.key, r]))
    expect(rows.receipt.pct).toBe(70); expect(rows.extraction.pct).toBe(50); expect(rows.chemists.pct).toBe(90)
    expect(rows.receipt.hint).toBe('7 of 10 expected statements'); expect(rows.critical.tone).toBe('green')
  })
  it('does not divide by zero and does not let approvals decide whether sales are final', () => {
    const r = readiness({ ...ok, settlementsTotal: 0, settlementsMoving: 0, matchedValue: 0, knownProductValue: 0 })
    expect(r.rows.find(x => x.key === 'approval')!.pct).toBeNull()
    expect(readiness({ ...ok, settlementsMoving: 0 }).ready).toBe(true)
  })
})

describe('cockpit page wiring', () => {
  const page = readFileSync('app/o/[slug]/page.tsx', 'utf8')
  it('every tile opens a screen that exists', () => {
    const paths = new Set([...page.matchAll(/\$\{base\}\/([a-z]+)/g)].map(m => m[1]))
    expect(paths.size).toBeGreaterThan(4)
    for (const p of paths) expect(existsSync(`app/o/[slug]/${p}/page.tsx`), p).toBe(true)
  })
  it('the sections follow permissions and the menu has the cockpit', () => {
    expect(page).toMatch(/ok\('statements\.view'\)/); expect(page).toMatch(/ok\('settlements\.view'\)/)
    const nav = readFileSync('lib/permissions.ts', 'utf8')
    expect(nav).toContain("label: 'Business cockpit', href: ''"); expect(nav).not.toContain("label: 'Dashboard'")
  })
  it('the old cockpit address still works', () => {
    expect(readFileSync('app/o/[slug]/cockpit/page.tsx', 'utf8')).toContain('redirect(')
  })
})
