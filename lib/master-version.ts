import type { SupabaseClient } from '@supabase/supabase-js'

export const STALE = 'This record was changed by someone else while you had it open. Reload the page to see the latest, then try again.'

/** The version number the screen was showing when the person opened it (hidden field "expected_version"), or null when the screen did not send one. */
export function expectedVersion(fd: FormData): number | null {
  const n = Number(fd.get('expected_version'))
  return Number.isInteger(n) && n > 0 ? n : null
}

/** After a save changed no rows: tells "someone else saved first" from "not allowed / not found". */
export async function whyNoRows(sb: SupabaseClient, table: string, match: Record<string, string>, expected: number | null): Promise<string> {
  if (expected) {
    let q = sb.from(table).select('version')
    for (const [k, v] of Object.entries(match)) q = q.eq(k, v)
    const { data } = await q.maybeSingle()
    if (data && Number((data as { version: number }).version) !== expected) return STALE
  }
  return 'Not permitted or not found.'
}
