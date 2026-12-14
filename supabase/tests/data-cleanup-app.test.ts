import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { NAV } from '@/lib/permissions'
import { term, usedByText, isBlocked, MAX_BATCH } from '@/lib/cleanup/config'

describe('data clean-up (app)', () => {
  const act = readFileSync('app/o/[slug]/cleanup/actions.ts', 'utf8')
  it('is in the Administration menu', () => {
    expect(NAV.find(n => n.href === '/cleanup')).toMatchObject({ group: 'Administration', label: 'Data clean-up' })
  })
  it('delete needs the typed word, the manage permission and goes through the safe database function', () => {
    expect(act).toContain("'DELETE'")
    expect(act).toContain('assertPerm(ctx.sb, ctx.org.id, KIND[kind].perm)')
    expect(act).toContain("rpc('cleanup_delete'")
    expect(act).toContain('log_event')
  })
  it('"all that match" is worked out again on the server and capped', () => {
    expect(act).toContain("fd.get('mode') === 'all'")
    expect(act).toContain('findMatches(')
    expect(MAX_BATCH).toBe(500)
  })
  it('search terms cannot break the filter', () => {
    expect(term('a,b(c)%_*\\ d')).toBe('a b c d')
  })
  it('describes what uses a record, and whether it is blocked', () => {
    const u = [{ id: 'x', source: 'sale lines', n: 135, blocks: true }, { id: 'x', source: 'aliases', n: 2, blocks: false }]
    expect(usedByText(u)).toBe('135 sale lines, 2 aliases')
    expect(isBlocked(u)).toBe(true)
    expect(isBlocked([u[1]])).toBe(false)
    expect(usedByText([])).toBe('Nothing')
  })
})
