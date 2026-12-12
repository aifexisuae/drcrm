import { supabaseAdmin } from '@/lib/supabase/admin'

/**
 * A statement is flagged "needs review" when it is extracted with a repeated or unreadable row, or when lines wait in Exceptions.
 * Once no line of it waits in Exceptions any more and no row was unreadable, the flag has done its job and the statement becomes "extracted".
 * Only files that already have lines are touched (a PDF waiting for its first extraction keeps its status). Never throws.
 */
export async function refreshStatementStatuses(orgId: string, onlyFileId?: string): Promise<number> {
  try {
    const sb = supabaseAdmin()
    let q = sb.from('statement_files').select('id').eq('org_id', orgId).eq('status', 'needs_review').gt('row_count', 0).limit(100)
    if (onlyFileId) q = q.eq('id', onlyFileId)
    const { data: files } = await q
    let changed = 0
    for (const f of files ?? []) {
      const [open, unreadable] = await Promise.all([
        sb.from('statement_lines').select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('file_id', f.id).eq('match_status', 'exception'),
        sb.from('statement_source_rows').select('id', { count: 'exact', head: true }).eq('org_id', orgId).eq('file_id', f.id).eq('outcome', 'unreadable'),
      ])
      if (open.error || unreadable.error || open.count || unreadable.count) continue
      const { error } = await sb.from('statement_files').update({ status: 'extracted' }).eq('id', f.id).eq('org_id', orgId).eq('status', 'needs_review')
      if (!error) changed++
    }
    return changed
  } catch { return 0 }
}
