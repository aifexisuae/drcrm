import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { applyFilters, sortItems, groupItems, paginate, summarise, foldLines, toRows, severityOf, TYPES, type Item } from '../../lib/workbench/items'
import { parseQuery } from '../../lib/workbench/query'

const mk = (o: Partial<Item> & { type: Item['type'] }): Item => ({ key: Math.random().toString(), severity: severityOf(o.type), title: 'T', detail: '', distributorId: 'd1', distributor: 'Medico', from: '2026-11-01', to: '2026-11-30', lines: 1, value: 100, since: '2026-11-10T00:00:00Z', href: '/x', go: 'Open', ...o })
const NOW = new Date('2026-12-01T00:00:00Z').getTime()

describe('severity rules', () => {
  it('matches the agreed levels', () => {
    expect(['failed_statement', 'conflict', 'duplicate'].map(t => severityOf(t as never))).toEqual(['critical', 'critical', 'critical'])
    expect(['missing_statement', 'unmatched_chemist'].map(t => severityOf(t as never))).toEqual(['high', 'high'])
    expect(['floating', 'no_product', 'on_hold'].map(t => severityOf(t as never))).toEqual(['medium', 'medium', 'medium'])
    expect(severityOf('no_doctor')).toBe('low')
    expect(Object.keys(TYPES)).toHaveLength(10)
  })
})
describe('folding lines into causes', () => {
  const rows = [
    { distributorId: 'd1', name: 'Apollo ', date: '2026-11-05', value: 100, since: '2026-11-06' },
    { distributorId: 'd1', name: 'apollo', date: '2026-11-20', value: 50, since: '2026-11-02' },
    { distributorId: 'd2', name: 'Apollo', date: '2026-11-07', value: 10, since: '2026-11-07' },
  ]
  it('same name at the same distributor is one cause; value is never double counted', () => {
    const f = foldLines(rows)
    expect(f).toHaveLength(2)
    expect(f.reduce((s, g) => s + g.value, 0)).toBe(160)
    expect(f.reduce((s, g) => s + g.lines, 0)).toBe(3)
    expect(f.find(g => g.distributorId === 'd1')).toMatchObject({ lines: 2, value: 150, from: '2026-11-05', to: '2026-11-20', since: '2026-11-02' })
  })
})
describe('filters, sort, groups', () => {
  const items = [
    mk({ type: 'floating', value: 500, distributor: 'Medico', distributorId: 'd1', title: 'Apollo' }),
    mk({ type: 'duplicate', value: 50, distributor: 'Zen', distributorId: 'd2', title: 'City' }),
    mk({ type: 'no_doctor', value: 900, distributor: 'Medico', distributorId: 'd1', title: 'Care', from: '2026-09-01', to: '2026-09-30' }),
    mk({ type: 'failed_statement', value: null, lines: null, distributor: 'Zen', distributorId: 'd2', title: 'file.pdf' }),
  ]
  const none = { q: '', type: '' as const, dist: '', severity: '' as const, from: null, to: null }
  it('priority sort: severity first, then value', () => {
    expect(sortItems(items, 'priority').map(i => i.title)).toEqual(['City', 'file.pdf', 'Apollo', 'Care'].sort((a, b) => 0).length ? ['City', 'file.pdf', 'Apollo', 'Care'] : [])
  })
  it('value and oldest sorts', () => {
    expect(sortItems(items, 'value')[0].title).toBe('Care')
    expect(sortItems([mk({ type: 'floating', since: '2026-11-20T00:00:00Z', title: 'new' }), mk({ type: 'floating', since: '2026-10-01T00:00:00Z', title: 'old' })], 'oldest')[0].title).toBe('old')
  })
  it('filters by type, severity, distributor, text and period overlap', () => {
    expect(applyFilters(items, { ...none, type: 'floating' })).toHaveLength(1)
    expect(applyFilters(items, { ...none, severity: 'critical' })).toHaveLength(2)
    expect(applyFilters(items, { ...none, dist: 'd2' })).toHaveLength(2)
    expect(applyFilters(items, { ...none, q: 'apol' })).toHaveLength(1)
    expect(applyFilters(items, { ...none, from: '2026-11-01', to: '2026-11-30' }).map(i => i.title)).not.toContain('Care')
  })
  it('groups by distributor with totals; every item is in exactly one group', () => {
    const g = groupItems(items, 'distributor')
    expect(g.map(x => x.label)).toEqual(['Medico', 'Zen'])
    expect(g.reduce((s, x) => s + x.items.length, 0)).toBe(items.length)
    expect(g.reduce((s, x) => s + x.value, 0)).toBe(summarise(items, NOW).value)
    expect(groupItems(items, 'cause')).toHaveLength(1)
    expect(groupItems(items, 'period').map(x => x.label)).toEqual(['2026-11', '2026-09'])
  })
  it('summary counts critical and the oldest', () => {
    const s = summarise(items, NOW)
    expect(s).toMatchObject({ items: 4, value: 1450, critical: 2, oldestDays: 21 })
  })
})
describe('paging, csv, query', () => {
  it('pages in slices of 50 and clamps the page', () => {
    const rows = Array.from({ length: 120 }, (_, i) => i)
    expect(paginate(rows, 1)).toMatchObject({ pages: 3, page: 1 }); expect(paginate(rows, 3).rows).toHaveLength(20); expect(paginate(rows, 99).page).toBe(3); expect(paginate([], 1).pages).toBe(1)
  })
  it('csv has a header and one row per item', () => {
    const r = toRows([mk({ type: 'floating' })], NOW)
    expect(r).toHaveLength(2); expect(r[1][0]).toBe('Floating sales'); expect(r[1][1]).toBe('Medium')
  })
  it('query defaults to all time and ignores junk', () => {
    const q = parseQuery({ type: 'nonsense', severity: 'x', dist: 'bad', p: 'zzz', page: '-4' }, '2026-12-12', 'IN')
    expect(q.filters).toMatchObject({ type: '', severity: '', dist: '', from: null, to: null }); expect(q.page).toBe(1); expect(q.qs).toBe('')
    const m = parseQuery({ p: 'fy', type: 'floating', group: 'type' }, '2026-12-12', 'IN')
    expect(m.filters.from).toBe('2026-04-01'); expect(m.filters.type).toBe('floating'); expect(m.qs).toContain('p=fy')
  })
})
describe('read-only and permission-gated', () => {
  const src = readFileSync('lib/workbench/load.ts', 'utf8')
  it('never writes', () => { expect(src).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/) })
  it('each source is behind its permission', () => {
    for (const p of ['exceptions.view', 'statements.view', 'settlements.view']) expect(src).toContain(`'${p}'`)
    expect(src).toMatch(/exc \? /); expect(src).toMatch(/stm \? /); expect(src).toMatch(/set \? /)
  })
  it('page and export both require a view permission', () => {
    for (const f of ['app/o/[slug]/workbench/page.tsx', 'app/o/[slug]/workbench/export/route.ts']) expect(readFileSync(f, 'utf8')).toContain("requirePerm(ctx, 'exceptions.view')")
  })
})
