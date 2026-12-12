import { resolvePeriod } from '@/lib/cockpit/period'
import { TYPES, SEVERITY, type Filters, type GroupBy, type SortKey, type TypeKey, type Severity } from './items'

type SP = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => String(Array.isArray(v) ? v[0] : v ?? '')
export type WbQuery = { filters: Filters; sort: SortKey; group: GroupBy; page: number; periodKey: string; qs: string }

/** Reads the page's address bar into filters. Anything unrecognised is ignored, so a bad link just shows everything. Default period is "all time". */
export function parseQuery(sp: SP, today: string, country: string): WbQuery {
  const type = one(sp.type) in TYPES ? (one(sp.type) as TypeKey) : ''
  const severity = one(sp.severity) in SEVERITY ? (one(sp.severity) as Severity) : ''
  const dist = /^[0-9a-f-]{36}$/i.test(one(sp.dist)) ? one(sp.dist) : ''
  const q = one(sp.q).slice(0, 80)
  const pk = ['month', 'prev', 'fy', 'custom'].includes(one(sp.p)) ? one(sp.p) : 'all'
  const per = pk === 'all' ? null : resolvePeriod({ p: pk, from: one(sp.from), to: one(sp.to) }, today, country)
  const sort = (['priority', 'value', 'oldest'] as const).find(s => s === one(sp.sort)) ?? 'priority'
  const group = (['cause', 'distributor', 'type', 'period', 'none'] as const).find(g => g === one(sp.group)) ?? 'cause'
  const page = Math.max(1, parseInt(one(sp.page), 10) || 1)
  const keep: [string, string][] = [['q', q], ['type', type], ['severity', severity], ['dist', dist], ['p', pk === 'all' ? '' : pk], ['from', pk === 'custom' ? one(sp.from) : ''], ['to', pk === 'custom' ? one(sp.to) : ''], ['sort', sort === 'priority' ? '' : sort], ['group', group === 'cause' ? '' : group]]
  const qs = keep.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  return { filters: { q, type, dist, severity, from: per?.from ?? null, to: per?.to ?? null }, sort, group, page, periodKey: pk, qs }
}
