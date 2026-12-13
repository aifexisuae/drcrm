import type { SupabaseClient } from '@supabase/supabase-js'
import type { Alias } from './match'

/**
 * Chemist names a reviewer confirmed for ONE distributor ("on Ferns statements, this printed name is this chemist").
 * They are used as extra aliases, but only when matching that distributor's statements, so the same spelling at another distributor is never trusted by accident.
 * Never throws: when the table cannot be read the statement is simply matched without them.
 */
export type ScopedAlias = Alias & { distributor_id: string }

export async function loadScopedAliases(admin: SupabaseClient, orgId: string, distributorId?: string): Promise<ScopedAlias[]> {
  const out: ScopedAlias[] = []
  try {
    for (let from = 0; ; from += 1000) {
      let q = admin.from('chemist_mappings').select('distributor_id,pharmacy_id,raw_norm').eq('org_id', orgId).eq('status', 'approved')
      if (distributorId) q = q.eq('distributor_id', distributorId)
      const { data, error } = await q.order('id').range(from, from + 999)
      if (error || !data) break
      for (const r of data) out.push({ distributor_id: r.distributor_id as string, pharmacy_id: r.pharmacy_id as string, normalized: r.raw_norm as string })
      if (data.length < 1000) break
    }
  } catch { /* match without them */ }
  return out
}
