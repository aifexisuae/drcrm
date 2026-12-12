/** The Exception workbench: one list of everything that needs attention. Pure rules for severity, grouping, filtering, sorting and export. */
export type TypeKey = 'unmatched_chemist' | 'duplicate' | 'conflict' | 'floating' | 'no_product' | 'no_doctor' | 'failed_statement' | 'missing_statement' | 'late_statement' | 'on_hold'
export type Severity = 'critical' | 'high' | 'medium' | 'low'

export const TYPES: Record<TypeKey, { label: string; severity: Severity; chip: string }> = {
  duplicate: { label: 'Duplicate', severity: 'critical', chip: 'amber' },
  conflict: { label: 'Conflict', severity: 'critical', chip: 'amber' },
  failed_statement: { label: 'Failed statement', severity: 'critical', chip: 'red' },
  unmatched_chemist: { label: 'Unmatched chemist', severity: 'high', chip: 'amber' },
  missing_statement: { label: 'Missing statement', severity: 'high', chip: 'red' },
  late_statement: { label: 'Statement due', severity: 'medium', chip: 'amber' },
  floating: { label: 'Floating sales', severity: 'medium', chip: 'blue' },
  no_product: { label: 'Product not in list', severity: 'medium', chip: 'blue' },
  on_hold: { label: 'Settlement on hold', severity: 'medium', chip: 'amber' },
  no_doctor: { label: 'No doctor linked', severity: 'low', chip: '' },
}
export const SEVERITY: Record<Severity, { label: string; rank: number; chip: string }> = {
  critical: { label: 'Critical', rank: 0, chip: 'red' }, high: { label: 'High', rank: 1, chip: 'amber' }, medium: { label: 'Medium', rank: 2, chip: 'blue' }, low: { label: 'Low', rank: 3, chip: '' },
}

export type Item = {
  key: string; type: TypeKey; severity: Severity
  title: string; detail: string
  distributorId: string | null; distributor: string
  from: string | null; to: string | null          // the dates the problem covers (sales dates, or the statement period)
  lines: number | null; value: number | null      // sales lines and value; null where it is not a sales line
  since: string                                    // when it appeared (ISO), for age
  href: string; go: string                         // the screen that fixes it
}
export const severityOf = (t: TypeKey): Severity => TYPES[t].severity

export type Filters = { q: string; type: TypeKey | ''; dist: string; severity: Severity | ''; from: string | null; to: string | null }
export type SortKey = 'priority' | 'value' | 'oldest'
export type GroupBy = 'cause' | 'distributor' | 'type' | 'period' | 'none'

const overlaps = (i: Item, from: string | null, to: string | null) => (!from || !i.to || i.to >= from) && (!to || !i.from || i.from <= to)
export function applyFilters(items: Item[], f: Filters): Item[] {
  const q = f.q.trim().toLowerCase()
  return items.filter(i =>
    (!f.type || i.type === f.type) && (!f.dist || i.distributorId === f.dist) && (!f.severity || i.severity === f.severity) &&
    overlaps(i, f.from, f.to) && (!q || `${i.title} ${i.detail} ${i.distributor} ${TYPES[i.type].label}`.toLowerCase().includes(q)))
}

export function sortItems(items: Item[], by: SortKey): Item[] {
  const sev = (i: Item) => SEVERITY[i.severity].rank, val = (i: Item) => i.value ?? -1
  const age = (a: Item, b: Item) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0)
  const cmp: Record<SortKey, (a: Item, b: Item) => number> = {
    priority: (a, b) => sev(a) - sev(b) || val(b) - val(a) || age(a, b),
    value: (a, b) => val(b) - val(a) || sev(a) - sev(b) || age(a, b),
    oldest: (a, b) => age(a, b) || sev(a) - sev(b) || val(b) - val(a),
  }
  return [...items].sort(cmp[by])
}

export type Summary = { items: number; value: number; critical: number; oldestDays: number; oldestLabel: string }
/** Sales value counts each sales line once: the line-based types are mutually exclusive (a line has exactly one status), and statements and settlements carry no value. */
export function summarise(items: Item[], now: number): Summary {
  let oldest: Item | null = null
  for (const i of items) if (!oldest || i.since < oldest.since) oldest = i
  return {
    items: items.length, value: items.reduce((s, i) => s + (i.value ?? 0), 0), critical: items.filter(i => i.severity === 'critical').length,
    oldestDays: oldest ? ageDays(oldest.since, now) : 0, oldestLabel: oldest ? `${TYPES[oldest.type].label}${oldest.distributor ? ` in ${oldest.distributor}` : ''}` : '',
  }
}
export const ageDays = (since: string, now: number) => Math.max(0, Math.floor((now - new Date(since).getTime()) / 86_400_000))
export const ageText = (since: string, now: number) => { const d = ageDays(since, now); return d === 0 ? 'Today' : d === 1 ? '1 day' : `${d} days` }

export type Group = { label: string; items: Item[]; value: number }
export function groupItems(items: Item[], by: GroupBy): Group[] {
  if (by === 'cause' || by === 'none') return [{ label: '', items, value: items.reduce((s, i) => s + (i.value ?? 0), 0) }]
  const keyOf = (i: Item) => by === 'distributor' ? (i.distributor || 'No distributor') : by === 'type' ? TYPES[i.type].label : (i.to ? i.to.slice(0, 7) : 'No period')
  const m = new Map<string, Item[]>()
  for (const i of items) { const k = keyOf(i); m.set(k, [...(m.get(k) ?? []), i]) }
  return [...m.entries()].map(([label, its]) => ({ label, items: its, value: its.reduce((s, i) => s + (i.value ?? 0), 0) }))
    .sort((a, b) => (by === 'period' ? (a.label < b.label ? 1 : -1) : b.value - a.value || a.label.localeCompare(b.label)))
}

export function paginate<T>(rows: T[], page: number, size = 50): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size)), p = Math.min(Math.max(1, page), pages)
  return { rows: rows.slice((p - 1) * size, p * size), page: p, pages }
}

export function toRows(items: Item[], now: number): unknown[][] {
  return [['Type', 'Severity', 'What is wrong', 'Detail', 'Distributor', 'From', 'To', 'Lines', 'Sales value', 'Waiting (days)', 'Where to fix it'],
    ...items.map(i => [TYPES[i.type].label, SEVERITY[i.severity].label, i.title, i.detail, i.distributor, i.from ?? '', i.to ?? '', i.lines ?? '', i.value ?? '', ageDays(i.since, now), i.go])]
}

/** One sales line as the loader reads it. */
export type LineRow = { distributorId: string | null; name: string; date: string; value: number; since: string }
/** Folds lines that share a cause (the same distributor and the same printed name) into one row, keeping every line counted once. */
export function foldLines(rows: LineRow[]): { distributorId: string | null; name: string; from: string; to: string; lines: number; value: number; since: string }[] {
  const m = new Map<string, { distributorId: string | null; name: string; from: string; to: string; lines: number; value: number; since: string }>()
  for (const r of rows) {
    const k = `${r.distributorId ?? ''}|${r.name.trim().toLowerCase()}`
    const g = m.get(k)
    if (!g) m.set(k, { distributorId: r.distributorId, name: r.name.trim(), from: r.date, to: r.date, lines: 1, value: r.value, since: r.since })
    else { g.lines++; g.value += r.value; if (r.date < g.from) g.from = r.date; if (r.date > g.to) g.to = r.date; if (r.since < g.since) g.since = r.since }
  }
  return [...m.values()]
}
