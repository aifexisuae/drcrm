import type { SupabaseClient } from '@supabase/supabase-js'
import { BUCKET } from './pipeline'
import { logRead } from './readlog'

export type ResetResult = { ok: true; files: number; lines: number } | { ok: false; message: string }

/**
 * Clears what was extracted from statement files so they can be read again.
 * keepFile=true  : lines, exceptions and review drafts go; the uploaded file stays (status back to "uploaded").
 * keepFile=false : the file itself is removed too (so the agent can fetch and read it again from the source).
 * Refused when any line already feeds a settlement: those numbers must not change underneath a settlement.
 */
export async function resetFiles(admin: SupabaseClient, orgId: string, fileIds: string[], keepFile: boolean, actorId: string | null = null): Promise<ResetResult> {
  if (!fileIds.length) return { ok: true, files: 0, lines: 0 }
  // What the story needs to remember about each file, taken before anything is removed.
  const { data: snap } = await admin.from('statement_files').select('id,filename,sha256,distributor_id,period_start,period_end').eq('org_id', orgId).in('id', fileIds)
  const lineIds: string[] = []
  for (const f of fileIds) {
    for (let n = 0; ; n += 1000) {
      const { data, error } = await admin.from('statement_lines').select('id').eq('org_id', orgId).eq('file_id', f).order('id').range(n, n + 999)
      if (error) return { ok: false, message: error.message }
      lineIds.push(...(data ?? []).map(x => x.id))
      if (!data || data.length < 1000) break
    }
  }
  for (let i = 0; i < lineIds.length; i += 200) {
    const { count } = await admin.from('settlement_lines').select('line_id', { count: 'exact', head: true }).eq('org_id', orgId).in('line_id', lineIds.slice(i, i + 200))
    if (count) return { ok: false, message: 'Some of these lines are already part of a settlement, so they cannot be cleared. Reverse that settlement first.' }
  }
  for (let i = 0; i < lineIds.length; i += 200) {
    const part = lineIds.slice(i, i + 200)
    const a = await admin.from('match_exceptions').delete().eq('org_id', orgId).in('line_id', part)
    if (a.error) return { ok: false, message: a.error.message }
    const b = await admin.from('statement_lines').delete().eq('org_id', orgId).in('id', part)
    if (b.error) return { ok: false, message: b.error.message }
  }
  // File-level duplicate / conflict notices belong to no sales line (they say "Row 64 of <file> repeats ..."), so clearing by line misses them: clear them by the file's name.
  const { data: named } = await admin.from('statement_files').select('filename').eq('org_id', orgId).in('id', fileIds)
  for (const n of new Set((named ?? []).map(f => String(f.filename)))) {
    const like = '%' + n.replace(/[\\%_]/g, m => '\\' + m) + '%'
    const c = await admin.from('match_exceptions').delete().eq('org_id', orgId).is('line_id', null).eq('status', 'open').in('kind', ['duplicate', 'conflict']).like('detail', like)
    if (c.error) return { ok: false, message: c.error.message }
  }
  await admin.from('statement_source_rows').delete().eq('org_id', orgId).in('file_id', fileIds)
  await admin.from('statement_match_decisions').delete().eq('org_id', orgId).in('file_id', fileIds)
  if (keepFile) {
    await admin.from('statement_files').update({ status: 'uploaded', row_count: null, error: null, last_attempt_id: null }).eq('org_id', orgId).in('id', fileIds)
  } else {
    const { data: files } = await admin.from('statement_files').select('id,storage_path').eq('org_id', orgId).in('id', fileIds)
    const del = await admin.from('statement_files').delete().eq('org_id', orgId).in('id', fileIds)
    if (del.error) return { ok: false, message: del.error.message }
    if (files?.length) await admin.storage.from(BUCKET).remove(files.map(f => f.storage_path))
  }
  for (const f of snap ?? []) await logRead(admin, { orgId, event: keepFile ? 'cleared' : 'deleted', file: { id: f.id, filename: f.filename, sha256: f.sha256, distributor_id: f.distributor_id, period_start: f.period_start, period_end: f.period_end }, actorId, details: { lines: fileIds.length === 1 ? lineIds.length : null } })
  return { ok: true, files: fileIds.length, lines: lineIds.length }
}
