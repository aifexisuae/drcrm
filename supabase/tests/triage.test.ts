import { describe, it, expect } from 'vitest'
import { triage } from '../../lib/statements/triage'

const row = (raw: string, value: number, c: { strong?: boolean }[]) => ({ raw, value, candidates: c })

describe('triage of chemists to confirm', () => {
  it('accepts a clear best match, rejects a chemist nobody resembles, and keeps the money-carrying doubtful ones for a person', () => {
    const t = triage([row('A', 100, [{ strong: true }]), row('B', 50, []), row('C', 900, [{}]), row('D', 5, [{}]), row('E', 5, [{}])])
    expect(t.decision.get('A')).toBe('accepted')
    expect(t.decision.get('B')).toBe('rejected')
    expect(t.decision.get('C')).toBe('pending')            // carries almost all the doubtful money
    expect(t.decision.get('D')).toBe('rejected')           // the small tail is parked
    expect(t.tail.has('D') && t.tail.has('E')).toBe(true)
    expect(t.stats).toMatchObject({ total: 5, accepted: 1, noCandidate: 1, tail: 2, needYou: 1 })
  })
  it('lists doubtful rows biggest first and never more than the limit', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row('R' + i, 100, [{}]))   // equal values: the 80% rule alone would keep 32
    const t = triage(rows, { max: 10 })
    expect(t.stats.needYou).toBe(10)
    expect(t.stats.tail).toBe(30)
  })
  it('reports how much of the value needs no decision', () => {
    const t = triage([row('A', 800, [{ strong: true }]), row('B', 200, [{}])])
    expect(t.stats.valueTotal).toBe(1000)
    expect(t.stats.valueHandled).toBe(800)
  })
  it('handles an empty list', () => {
    expect(triage([]).stats).toMatchObject({ total: 0, needYou: 0 })
  })
})
