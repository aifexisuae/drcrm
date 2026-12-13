type Admin = { from: (t: string) => any }   // eslint-disable-line @typescript-eslint/no-explicit-any

export type CachedRead = { kind: string; value_basis: string | null; csv: string; note: string; rows: number; created_at: string }
type Key = { orgId: string; sha256: string | null; distributorId: string | null; periodStart: string | null; periodEnd: string | null }
const ok = (k: Key) => !!(k.sha256 && k.distributorId && k.periodStart && k.periodEnd)

/**
 * The earlier AI read of this exact file (same fingerprint, distributor and period), if there is one.
 * Never throws: when the table does not exist yet (migration not run) or anything fails, the file is simply read again.
 */
export async function findCachedRead(admin: Admin, k: Key): Promise<CachedRead | null> {
  if (!ok(k)) return null
  try {
    const { data, error } = await admin.from('statement_read_cache').select('kind,value_basis,csv,note,rows,created_at')
      .eq('org_id', k.orgId).eq('sha256', k.sha256).eq('distributor_id', k.distributorId).eq('period_start', k.periodStart).eq('period_end', k.periodEnd).maybeSingle()
    return error ? null : (data as CachedRead | null)
  } catch { return null }
}

/** Keeps the rows of an AI read so the same file is not read again. Never throws and never blocks the read. */
export async function saveCachedRead(admin: Admin, k: Key, r: { kind: string; value_basis: string | null; csv: string; note: string; rows: number }): Promise<void> {
  if (!ok(k)) return
  try {
    const { error } = await admin.from('statement_read_cache').upsert({
      org_id: k.orgId, sha256: k.sha256, distributor_id: k.distributorId, period_start: k.periodStart, period_end: k.periodEnd,
      kind: r.kind, value_basis: r.value_basis, csv: r.csv, note: r.note.slice(0, 4000), rows: r.rows, created_at: new Date().toISOString(),
    }, { onConflict: 'org_id,sha256,distributor_id,period_start,period_end' })
    if (error) console.error('statement_read_cache could not be written:', error.message)
  } catch (e) { console.error('statement_read_cache could not be written:', (e as Error).message) }
}
