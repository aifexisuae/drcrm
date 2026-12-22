// Turns audit entries for one master-data record into plain rows: when, who, field, old -> new, version.

export type HistoryEntry = { id: number; created_at: string; actor_kind: string; actor_name: string | null; action: string; entity: string; details: unknown }
export type HistoryRow = { key: string; entryId: number; first: boolean; at: string; who: string; field: string; from: string; to: string; version: string }

const SKIP = new Set(['version', 'updated_at', 'updated_by', 'created_at', 'org_id', 'id'])
const LABEL: Record<string, string> = {
  hq: 'HQ / City', mr_user_id: 'MR', asm_user_id: 'ASM', mr_name: 'MR name', settlement_cycle: 'Settlement cycle', cleared_till: 'Cleared till', tax_id: 'Tax ID', tax_id_type: 'Tax ID type',
  registered_name: 'Registered name', trading_name: 'Trading name', active: 'Status', pack: 'Pack', aliases: 'Other names', scheme: 'Scheme', territory: 'Area', specialty: 'Specialty', name: 'Name', code: 'Code', country: 'Country', address: 'Address',
}
const humanize = (k: string) => LABEL[k] ?? (k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' '))
const clip = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
type D = Record<string, unknown>
const obj = (x: unknown): D => (x && typeof x === 'object' && !Array.isArray(x) ? (x as D) : {})

function value(k: string, v: unknown, nameOf: (id: string) => string | null): string {
  if (v === null || v === undefined || v === '') return '—'
  if (k === 'active') return v ? 'Active' : 'Inactive'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (k.endsWith('_user_id') && typeof v === 'string') return nameOf(v) ?? 'A team member'
  if (Array.isArray(v)) return v.length ? clip(v.join('; ')) : '—'
  if (typeof v === 'object') return clip(JSON.stringify(v))
  return clip(String(v))
}

export function userIdsIn(entries: HistoryEntry[]): string[] {
  const ids = new Set<string>()
  for (const e of entries) {
    const ch = obj(obj(e.details).changed)
    for (const [k, c] of Object.entries(ch)) if (k.endsWith('_user_id')) for (const s of [obj(c).old, obj(c).new]) if (typeof s === 'string') ids.add(s)
  }
  return [...ids]
}

/** MR ids named in the MR-link entries of a doctor or product, so their names can be shown. */
export function mrIdsIn(entries: HistoryEntry[]): string[] {
  const ids = new Set<string>()
  for (const e of entries) if (e.entity === 'product_mrs' || e.entity === 'doctor_mrs') { const t = obj(obj(e.details).row).mr_id; if (typeof t === 'string') ids.add(t) }
  return [...ids]
}

/** HQ / City ids named in an MR's HQ / City entries, so their names can be shown. */
export function hqIdsIn(entries: HistoryEntry[]): string[] {
  const ids = new Set<string>()
  for (const e of entries) if (e.entity === 'mr_hqs' || e.entity === 'mr_territories') { const t = obj(obj(e.details).row).hq_id ?? obj(obj(e.details).row).territory_id; if (typeof t === 'string') ids.add(t) }
  return [...ids]
}

export function historyRows(entries: HistoryEntry[], nameOf: (id: string) => string | null = () => null): HistoryRow[] {
  const out: HistoryRow[] = []
  for (const e of entries) {
    const d = obj(e.details)
    const who = e.actor_kind === 'system' ? 'System' : e.actor_kind === 'platform' ? 'Platform admin' : (e.actor_name || 'A team member')
    const base = { entryId: e.id, at: e.created_at, who }
    const push = (field: string, from: string, to: string, version: string) =>
      out.push({ ...base, key: `${e.id}-${out.length}`, first: !out.some(r => r.entryId === e.id), field, from, to, version })
    if (e.entity === 'product_mrs' || e.entity === 'doctor_mrs') {
      const r = obj(d.row)
      const who2 = (typeof r.mr_id === 'string' && nameOf(r.mr_id)) || 'An MR'
      if (e.action === 'insert') push('MR linked', '—', `${who2} from ${String(r.valid_from ?? '—')}`, '—')
      else if (e.action === 'update' && obj(obj(d.changed).valid_to).new !== undefined) push('MR link ended', '—', `${who2} to ${String(obj(obj(d.changed).valid_to).new ?? '—')}`, '—')
      continue
    }
    if (e.entity === 'mr_hqs' || e.entity === 'mr_territories') {
      const r = obj(d.row)
      const hid = r.hq_id ?? r.territory_id
      const tname = (typeof hid === 'string' && nameOf(hid)) || 'An HQ / City'
      if (e.action === 'insert') push('HQ / City added', '—', `${tname} from ${String(r.valid_from ?? '—')}`, '—')
      else if (e.action === 'update') {
        const ch = obj(d.changed)
        if (obj(ch.valid_to).new !== undefined) push('HQ / City ended', '—', `${String(obj(ch.valid_to).new ?? '—')}`, '—')
      }
      continue
    }
    if (e.entity === 'product_prices') {
      const r = obj(d.row)
      if (e.action === 'insert') push('New price', '—', `NRV ${r.nrv ?? '—'} · PTR ${r.ptr ?? '—'} from ${r.valid_from === '2000-01-01' ? 'always' : String(r.valid_from ?? '—')}`, '—')
      continue
    }
    if (e.action === 'insert') {
      const r = obj(d.row)
      push('Record created', '—', clip([r.registered_name, r.name, r.code].find(x => typeof x === 'string' && x) as string ?? '—'), 'v1')
    } else if (e.action === 'delete') {
      push('Record deleted', '—', '—', '—')
    } else {
      const ch = obj(d.changed)
      const v = obj(ch.version).new
      const ver = typeof v === 'number' ? `v${v}` : '—'
      let any = false
      for (const [k, c] of Object.entries(ch)) {
        if (SKIP.has(k)) continue
        any = true
        push(humanize(k), value(k, obj(c).old, nameOf), value(k, obj(c).new, nameOf), ver)
      }
      if (!any && typeof v === 'number') push('Saved', '—', '—', ver)
    }
  }
  return out
}
