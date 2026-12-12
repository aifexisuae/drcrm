import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadRoleTiles } from '../../lib/cockpit/roles'

// A tiny fake client: every count is 3, every list is empty, and we record which tables were asked for.
function fake(asked: string[]) {
  const chain = (t: string): any => {
    const c: any = { then: (r: any) => r({ count: 3, data: [] }) }
    for (const m of ['select', 'eq', 'is', 'not', 'in', 'or', 'limit']) c[m] = () => c
    c.__t = t; asked.push(t); return c
  }
  return { from: (t: string) => chain(t) } as any
}
const run = (perms: string[]) => { const asked: string[] = []; return loadRoleTiles(fake(asked), { org: 'o', userId: 'u', base: '/o/x', can: p => perms.includes(p) }).then(s => ({ s, asked })) }

describe('role-aware cockpit tiles', () => {
  it('a person with no matching permission sees no extra tiles and nothing is queried', async () => {
    const { s, asked } = await run([])
    expect(s).toEqual([]); expect(asked).toEqual([])
  })
  it('finance sees only the finance tiles they hold the permission for', async () => {
    const { s } = await run(['settlements.authorise_payment', 'settlements.record_payment', 'advances.approve'])
    expect(s.map(x => x.name)).toEqual(['Finance'])
    expect(s[0].tiles.map(t => t.l)).toEqual(['To authorise', 'Ready to pay', 'Advances pending'])
  })
  it('compliance tiles follow their own permissions', async () => {
    const { s } = await run(['mappings.approve', 'rules.approve'])
    expect(s[0].name).toBe('Compliance and control'); expect(s[0].tiles.map(t => t.l)).toEqual(['Mappings to approve', 'Rule versions'])
  })
  it('someone with several roles sees every group that applies', async () => {
    const { s } = await run(['settlements.authorise_payment', 'commitments.approve', 'statements.view'])
    expect(s.map(x => x.name)).toEqual(['Finance', 'Compliance and control'])
  })
  it('is read-only and filters field tiles to the person’s own doctors', () => {
    const src = readFileSync('lib/cockpit/roles.ts', 'utf8')
    expect(src).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/)
    expect(src).toContain('asm_user_id.eq.${userId},mr_user_id.eq.${userId}')
  })
  it('the cockpit shows them without removing anything', () => {
    const page = readFileSync('app/o/[slug]/page.tsx', 'utf8')
    expect(page).toContain('loadRoleTiles'); expect(page).toContain('Your next actions'); expect(page).toContain('sections.map')
  })
})
