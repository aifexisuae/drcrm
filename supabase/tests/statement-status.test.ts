import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

describe('a statement stops saying "needs review" once its exceptions are cleared', () => {
  const h = readFileSync('lib/statements/status.ts', 'utf8')
  it('only flips files that have lines, no open exception lines and no unreadable rows', () => {
    expect(h).toContain(".gt('row_count', 0)")
    expect(h).toContain(".eq('match_status', 'exception')")
    expect(h).toContain(".eq('outcome', 'unreadable')")
    expect(h).toMatch(/update\(\{ status: 'extracted' \}\)[^]*\.eq\('status', 'needs_review'\)/)
  })
  it('runs after every exception action and when the statement screens are opened', () => {
    const a = readFileSync('app/o/[slug]/exceptions/actions.ts', 'utf8')
    expect((a.match(/after\(\(\) => refreshStatementStatuses\(org\.id\)\)/g) ?? []).length).toBe(5)
    expect(readFileSync('app/o/[slug]/statements/page.tsx', 'utf8')).toContain('refreshStatementStatuses(ctx.org.id)')
    expect(readFileSync('app/o/[slug]/statements/[id]/page.tsx', 'utf8')).toContain('refreshStatementStatuses(ctx.org.id, id)')
  })
})
