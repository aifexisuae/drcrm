import type { SupabaseClient } from '@supabase/supabase-js'
import { LocalTime } from '@/components/LocalTime'
import { historyRows, userIdsIn, territoryIdsIn, mrIdsIn, type HistoryEntry } from '@/lib/master-history'

/** "Change history" card for one master-data record: who changed what, when, from which value to which. Read from the audit log. Shows nothing if the history cannot be read. */
export async function ChangeHistory({ sb, orgId, entity, id }: { sb: SupabaseClient; orgId: string; entity: 'doctors' | 'pharmacies' | 'distributors' | 'products' | 'mrs'; id: string }) {
  const { data, error } = await sb.rpc('master_history', { p_org: orgId, p_entity: entity, p_id: id })
  if (error || !Array.isArray(data)) return null
  const entries = data as HistoryEntry[]
  const ids = userIdsIn(entries)
  const { data: ppl } = ids.length ? await sb.from('profiles').select('id,full_name,email').in('id', ids) : { data: [] as { id: string; full_name: string | null; email: string }[] }
  const names = new Map((ppl ?? []).map(p => [p.id, p.full_name || p.email]))
  const mids = mrIdsIn(entries)
  if (mids.length) { const { data: ms } = await sb.from('mrs').select('id,name').in('id', mids); for (const m of ms ?? []) names.set(m.id as string, m.name as string) }
  const tids = territoryIdsIn(entries)
  if (tids.length) { const { data: ts } = await sb.from('territories').select('id,name').in('id', tids); for (const t of ts ?? []) names.set(t.id as string, t.name as string) }
  const rows = historyRows(entries, i => names.get(i) ?? null)
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <h2>Change history</h2>
      <p className="sub">Every change to this record: who changed what, and when. Latest 100 changes. The full record is in the audit log.</p>
      {!rows.length ? <div className="empty">No changes recorded yet.</div> : (
        <table>
          <thead><tr><th>When</th><th>Who</th><th>Field</th><th>Old → New</th><th>Version</th></tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key}>
                <td style={{ whiteSpace: 'nowrap' }}>{r.first ? <LocalTime ts={r.at} /> : null}</td>
                <td>{r.first ? r.who : null}</td>
                <td>{r.field}</td>
                <td>{r.from} → {r.to}</td>
                <td>{r.first ? r.version : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
