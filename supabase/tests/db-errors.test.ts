import { describe, it, expect } from 'vitest'
import { isMissingColumn } from '../../lib/db-errors'

describe('missing-column detection (the only error the fallback may hide)', () => {
  it('recognises a missing column', () => {
    expect(isMissingColumn({ code: '42703', message: 'column sales_ledger.rate does not exist' })).toBe(true)
    expect(isMissingColumn({ message: 'Could not find the "rate" column of "sales_ledger" in the schema cache' })).toBe(true)
  })
  it('does not hide other errors', () => {
    expect(isMissingColumn({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false)
    expect(isMissingColumn({ code: '42501', message: 'permission denied for view sales_ledger' })).toBe(false)
    expect(isMissingColumn(null)).toBe(false)
  })
})
