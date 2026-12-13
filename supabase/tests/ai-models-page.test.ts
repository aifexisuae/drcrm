import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { readsPdfPages } from '../../lib/ai/providers'

const src = readFileSync('app/o/[slug]/ai/page.tsx', 'utf8')
describe('AI models page (design D)', () => {
  it('keeps every existing action wired', () => {
    for (const a of ['saveSettings', 'addModel', 'addChosenModel', 'setKey', 'toggleModel', 'deleteModel', 'moveModel', 'testAI']) expect(src).toContain(`${a}.bind(null, slug`)
  })
  it('shows what each model can do and this month\'s use against its limit', () => {
    expect(src).toContain('Reads PDF pages'); expect(src).toContain('Text only'); expect(src).toContain('This month'); expect(src).toContain('paidCap')
    expect(readsPdfPages('anthropic')).toBe(true); expect(readsPdfPages('openrouter')).toBe(false)
  })
  it('limits and safeguards are one form with the same fields as before, and the old separate Limits card is gone', () => {
    for (const n of ['name="strategy"', 'name="free"', 'name="paid"', 'name="redact"', 'name="docs"']) expect(src).toContain(n)
    expect(src).not.toContain('>Limits</summary>')
  })
  it('add-model and test sections are still there, behind the same permissions', () => {
    expect(src).toContain('Add a model'); expect(src).toContain('Test the models'); expect(src).toContain('{manage && ('); expect(src).toContain('{use && (')
  })
  it('requires ai.view', () => { expect(src).toContain("requirePerm(ctx, 'ai.view')") })
})
