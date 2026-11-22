import { describe, it, expect } from 'vitest'
import { learnProfile, maskForAi, parseProfileReply, sampleRows } from '../../lib/statements/layout-ai'

const rows = [
  'ACME DISTRIBUTORS LTD', 'Customer wise Sales Report', 'Item | Qty | Value',
  'Customer: SHREE MEDICALS (C1001)', 'I001 | PARA 500 | 10 | 100.00', 'I002 | VIT C | 5 | 50.50', 'Total | 150.50',
  'Customer: HEALTH PLUS (C1002)', 'I001 | PARA 500 | 20 | 200.00', 'Total | 200.00',
  'Grand Total | 350.50',
]
const good = {
  name: 'Acme customer wise', ignore: ['^ACME DISTRIBUTORS', '^Customer wise Sales', '^Item \\|'],
  chemist: '^Customer: (?<name>.+?) \\((?<code>C\\d+)\\)$',
  item: '^(?<product_code>I\\d+) \\| (?<product>.+) \\| (?<sale_qty>\\d+) \\| (?<value>[\\d,.]+)$',
  subtotal: '^Total \\| (?<value>[\\d,.]+)$', grand_total: '^Grand Total \\| (?<value>[\\d,.]+)$',
}

describe('layout learner', () => {
  it('masks long digit runs and e-mails', () => {
    expect(maskForAi('Ph 9876543210 a@b.com')).toBe('Ph 9999999999 name@example.com')
  })
  it('samples and numbers rows', () => { expect(sampleRows(rows)).toContain('4: Customer: SHREE') })
  it('parses a fenced reply', () => { expect(parseProfileReply('```json\n{"a":1}\n```')).toEqual({ a: 1 }) })
  it('learns on the first try and proves it', async () => {
    const r = await learnProfile({ rows, ask: async () => JSON.stringify(good) })
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.result.total).toBe(350.5); expect(r.result.proof).toBe('both'); expect(r.attempts).toBe(1) }
  })
  it('repairs a wrong profile after being told what failed', async () => {
    const prompts: string[] = []
    const bad = { ...good, item: '^(?<product_code>I\\d+) \\| (?<product>.+) \\| (?<sale_qty>\\d+) \\| (?<value>\\d+)$' }
    let n = 0
    const r = await learnProfile({ rows, ask: async m => { prompts.push(m[1].content); return JSON.stringify(n++ === 0 ? bad : good) } })
    expect(r.ok).toBe(true)
    expect(prompts[1]).toContain('failed')
  })
  it('gives up after the attempts and never returns unproved rows', async () => {
    const r = await learnProfile({ rows, ask: async () => 'not json', maxAttempts: 2 })
    expect(r.ok).toBe(false)
  })
  it('rejects a profile whose subtotal does not add up', async () => {
    const wrong = rows.map(x => (x === 'Total | 150.50' ? 'Total | 999.00' : x))
    const r = await learnProfile({ rows: wrong, ask: async () => JSON.stringify(good), maxAttempts: 1 })
    expect(r.ok).toBe(false)
  })
})
