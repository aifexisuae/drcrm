import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { BUCKET } from './pipeline'
import { filedPath, monthOf, type Dest } from '../agent/filing'

/** Files a statement the app holds under processed/ or review/ (a real move in storage, then the paths are updated). A failure leaves the file where it was. */
export async function fileInApp(admin: SupabaseClient, fileId: string, dest: Dest): Promise<{ ok: boolean; message: string }> {
  const { data: f } = await admin.from('statement_files').select('id,storage_path,original_path,period_start,filed').eq('id', fileId).maybeSingle()
  if (!f) return { ok: false, message: 'The statement was not found.' }
  if (f.filed === dest) return { ok: true, message: `Already filed under ${dest}` }
  const month = monthOf(f.period_start)
  const to = filedPath(f.storage_path, dest, month)
  if (!to) return { ok: false, message: 'The stored path is not in a form that can be filed.' }
  const mv = await admin.storage.from(BUCKET).move(f.storage_path, to)
  if (mv.error) return { ok: false, message: 'Could not move the stored file: ' + mv.error.message }
  const patch: Record<string, unknown> = { storage_path: to, filed: dest, filed_at: new Date().toISOString() }
  if (f.original_path && f.original_path !== f.storage_path) {
    const to2 = filedPath(f.original_path, dest, month)
    if (to2 && !(await admin.storage.from(BUCKET).move(f.original_path, to2)).error) patch.original_path = to2
  }
  const up = await admin.from('statement_files').update(patch).eq('id', fileId)
  if (up.error) { await admin.storage.from(BUCKET).move(to, f.storage_path); return { ok: false, message: 'Could not record the new location: ' + up.error.message } }
  return { ok: true, message: `Filed under ${dest}/${month}` }
}
