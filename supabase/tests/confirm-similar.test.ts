import { describe, it, expect } from 'vitest'
import { buildIndex, matchPharmacy, isConfirmSimilar, CONFIRM_BELOW } from '@/lib/statements/match'

const ph = (id: string, n: string) => ({ id, registered_name: n, trading_name: null, tax_id: null, active: true })
const idx = buildIndex([ph('p1', 'Ganesh Medicals Kankanady Mangalore'), ph('p2', 'Shreya Medicals')], [])

describe('similar-name matches wait for confirmation', () => {
  it('threshold is 95', () => expect(CONFIRM_BELOW).toBe(95))
  it('a similar (not exact) name below 95% is held with a suggestion', () => {
    const r = matchPharmacy(idx, 'Ganesh Medicals Kankady Mangalore', null, 85) as { status: string; kind?: string; suggestedPharmacyId?: string; detail?: string; confidence?: number }
    expect(r.status).toBe('exception')
    expect(r.kind).toBe('low_confidence')
    expect(r.suggestedPharmacyId).toBe('p1')
    expect(Number(r.confidence)).toBeGreaterThanOrEqual(85)
    expect(Number(r.confidence)).toBeLessThan(95)
    expect(isConfirmSimilar({ kind: r.kind, detail: r.detail })).toBe(true)
  })
  it('exact names and saved aliases still match automatically', () => {
    expect(matchPharmacy(idx, 'Shreya Medicals', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'p2' })
    const a = buildIndex([ph('p1', 'Other')], [{ pharmacy_id: 'p1', normalized: 'ganesh medical kankanady' }])
    expect(matchPharmacy(a, 'Ganesh Medical Kankanady', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'p1', confidence: 100 })
  })
  it('a one-letter slip scoring 95% still matches by itself', () => {
    expect(matchPharmacy(idx, 'Ganesh Medicals Kankanadi Mangalore', null, 85)).toMatchObject({ status: 'matched', pharmacyId: 'p1', confidence: 95 })
  })
  it('ordinary low-confidence items are not confirm cards', () => {
    expect(isConfirmSimilar({ kind: 'low_confidence', detail: 'Weak match' })).toBe(false)
  })
})
