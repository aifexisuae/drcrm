import { chunk, mapPool } from '@/lib/parallel'
import { supabaseAdmin } from '@/lib/supabase/admin'

/** Every new doctor starts at this percentage. It can be changed per doctor on the Commitments page (a new version, with the history kept). */
export const DEFAULT_RATE_PCT = 30
export const DEFAULT_RATE_NOTE = 'Default rate (system)'
/** Same fixed early start date the Commitments page uses: a percentage has no dates of its own. */
const SINCE_ALWAYS = '2000-01-01'

/** Gives each of these new doctors the default percentage, in force straight away. Doctors that already have any percentage are left alone. Never throws: a failure only means the rate must be set by hand. */
export async function addDefaultRates(orgId: string, doctorIds: string[]): Promise<{ made: number; failed: boolean }> {
  if (!doctorIds.length) return { made: 0, failed: false }
  try {
    const sb = supabaseAdmin()
    const have = new Set<string>()
    await mapPool(chunk(doctorIds, 100), 4, async part => {
      const { data, error } = await sb.from('commitments').select('doctor_id').eq('org_id', orgId).in('doctor_id', part)
      if (error) throw error
      for (const r of data ?? []) have.add(r.doctor_id as string)
    })
    const todo = doctorIds.filter(id => !have.has(id))
    let made = 0, failed = false
    const now = new Date().toISOString()
    await mapPool(chunk(todo, 200), 4, async part => {
      const { error } = await sb.from('commitments').insert(part.map(id => ({
        org_id: orgId, doctor_id: id, percentage: DEFAULT_RATE_PCT, start_date: SINCE_ALWAYS, end_date: null, version: 1,
        status: 'approved', approved_at: now, note: DEFAULT_RATE_NOTE,
      })))
      if (error) failed = true; else made += part.length
    })
    return { made, failed }
  } catch { return { made: 0, failed: true } }
}
