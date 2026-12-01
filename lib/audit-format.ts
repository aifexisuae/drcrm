// Turns raw audit rows into sentences a person can read, and folds bursts of identical rows into one line.

export type AuditRow = { id: number; actor_id: string | null; actor_kind: string; action: string; entity: string; entity_id: string | null; details: unknown; created_at: string }

const NOUN: Record<string, string> = {
  match_exceptions: 'review item', ai_model_configs: 'AI model', ai_settings: 'AI settings', statement_files: 'statement', statement_lines: 'sales line',
  statement_attempts: 'import attempt', statement_match_decisions: 'match decision', pharmacies: 'chemist', pharmacy_aliases: 'chemist alias',
  pharmacy_distributors: 'chemist–distributor link', doctors: 'doctor', doctor_pharmacy_map: 'doctor–chemist link', products: 'product', product_prices: 'product price',
  distributors: 'distributor', settlements: 'settlement', settlement_lines: 'settlement line', commitments: 'commitment', advances: 'advance', adjustments: 'adjustment',
  distributor_reporting: 'statement schedule', expected_statements: 'expected statement', reminder_rules: 'reminder', agent_settings: 'AI agent setting', agent_cases: 'AI agent case', agent_actions: 'AI agent action',
  rule_versions: 'business rule', org_members: 'team member', roles: 'role', agent_source: 'agent source', agent_item: 'agent file', organizations: 'organisation',
}
const noun = (entity: string) => NOUN[entity] ?? entity.replace(/_/g, ' ').replace(/s$/, '')
const NOISE = new Set(['updated_at', 'created_at', 'last_attempt_id', 'hash', 'prev_hash', 'storage_path', 'sha256'])
const FIELD: Record<string, string> = { priority: 'order', enabled: 'on/off', status: 'status', error: 'note', filed_at: 'filed', filed: 'filed', row_count: 'rows', label: 'name', match_status: 'match' }
const show = (v: unknown) => (v === null || v === undefined ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 60)
const clip = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

type D = Record<string, unknown>
const obj = (x: unknown): D => (x && typeof x === 'object' && !Array.isArray(x) ? (x as D) : {})

/** One plain sentence for one entry. */
export function sentence(r: AuditRow): string {
  const d = obj(r.details)
  const row = obj(d.row)
  const n = noun(r.entity)
  const name = [row.registered_name, row.name, row.label, row.filename, row.code].find(x => typeof x === 'string' && x) as string | undefined
  switch (r.action) {
    case 'agent.local_upload': case 'agent.upload': return `Import agent received ${d.filename ? `“${d.filename}”` : 'a file'}${d.status ? ` (${String(d.status).replace(/_/g, ' ')})` : ''}`
    case 'reporting.exempt': return `Excused a missing statement${d.reason ? `: ${clip(String(d.reason), 80)}` : ''}${d.period_start ? ` (${String(d.period_start)} – ${String(d.period_end)})` : ''}`
    case 'reporting.unexempt': return 'Removed an exemption for a statement period'
    case 'agent.run': return `Import agent ran${d.status ? `: ${String(d.status).replace(/_/g, ' ')}` : ''}`
    case 'insert':
      if (r.entity === 'match_exceptions') return `Chemist flagged for review${row.detail ? `: ${clip(String(row.detail), 90)}` : ''}`
      return `Added ${/^[aeiou]/i.test(n) ? 'an' : 'a'} ${n}${name ? `: ${name}` : ''}`
    case 'delete': return `Removed ${/^[aeiou]/i.test(n) ? 'an' : 'a'} ${n}${name ? `: ${name}` : ''}`
    case 'update': {
      const ch = obj(d.changed)
      const keys = Object.keys(ch).filter(k => !NOISE.has(k))
      if (!keys.length) return `Updated ${/^[aeiou]/i.test(n) ? 'an' : 'a'} ${n}`
      const parts = keys.slice(0, 3).map(k => { const c = obj(ch[k]); return `${FIELD[k] ?? k.replace(/_/g, ' ')}: ${show(c.old)} → ${show(c.new)}` })
      return clip(`Changed ${n} — ${parts.join('; ')}${keys.length > 3 ? ` (+${keys.length - 3} more)` : ''}`, 200)
    }
    default: return clip(r.action.replace(/[._]/g, ' ').replace(/^\w/, c => c.toUpperCase()) + (name ? `: ${name}` : ''))
  }
}

export type AuditGroup = { first: AuditRow; last: AuditRow; count: number; text: string }

/** Neighbouring entries by the same actor doing the same kind of thing within a minute become one line with a count. */
export function group(rows: AuditRow[]): AuditGroup[] {
  const out: AuditGroup[] = []
  for (const r of rows) {
    const g = out[out.length - 1]
    const same = g && g.first.actor_kind === r.actor_kind && g.first.actor_id === r.actor_id && g.first.action === r.action && g.first.entity === r.entity
      && Math.abs(new Date(g.last.created_at).getTime() - new Date(r.created_at).getTime()) < 60_000
    if (same) { g.count++; g.last = r } else out.push({ first: r, last: r, count: 1, text: sentence(r) })
  }
  for (const g of out) if (g.count > 1) g.text = g.first.action === 'insert' ? `${g.count} × ${sentence(g.first).replace(/:.*$/, '')}` : `${g.count} × ${g.text}`
  return out
}
