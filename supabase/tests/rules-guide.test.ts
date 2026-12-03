import { describe, it, expect } from 'vitest'
import { allSamples, settingHelp } from '@/lib/rules-guide'

describe('rules guide examples', () => {
  it('match the settlement calculator', () => {
    const s = allSamples()
    expect(s.net).toMatchObject({ eligible: 90000, entitlement: 4500 })
    expect(s.netNoDeduct).toMatchObject({ eligible: 100000, entitlement: 5000 })
    expect(s.gross).toMatchObject({ eligible: 100000, entitlement: 5000 })
    expect(s.collections).toMatchObject({ eligible: 60000, entitlement: 3000 })
    expect(s.overReturn.eligible_business).toBe(0)
    expect(s.overReturn.warnings.length).toBe(1)
  })
  it('covers all four settings', () => {
    expect(settingHelp().map(h => h.key)).toEqual(['business_base', 'credit_notes_deducted', 'taxes_included', 'match_threshold'])
  })
})
