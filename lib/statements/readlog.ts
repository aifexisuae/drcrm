import type { ReadEvent } from './readstory'

type Admin = { from: (t: string) => any }   // eslint-disable-line @typescript-eslint/no-explicit-any
export type LogFile = { id: string | null; filename: string; sha256: string | null; distributor_id: string | null; period_start: string | null; period_end: string | null }

/**
 * Adds one line to the permanent statement read log. It keeps plain snapshots, so the story survives the file being cleared or deleted.
 * Never throws and never blocks the work it describes: if the log cannot be written (for example the migration has not been run yet) the import carries on.
 */
export async function logRead(admin: Admin, o: { orgId: string; event: ReadEvent; file: LogFile; actorId?: string | null; method?: string | null; model?: string | null; details?: Record<string, unknown> }): Promise<void> {
  try {
    const [dist, actor] = await Promise.all([
      o.file.distributor_id ? admin.from('distributors').select('name').eq('id', o.file.distributor_id).eq('org_id', o.orgId).maybeSingle() : Promise.resolve({ data: null }),
      o.actorId ? admin.from('profiles').select('full_name,email').eq('id', o.actorId).maybeSingle() : Promise.resolve({ data: null }),
    ])
    const { error } = await admin.from('statement_read_log').insert({
      org_id: o.orgId, event: o.event, file_id: o.file.id, sha256: o.file.sha256, filename: String(o.file.filename).replace(/\.extracted\.csv$/i, ''),
      distributor_id: o.file.distributor_id, distributor_name: dist.data?.name ?? null, period_start: o.file.period_start, period_end: o.file.period_end,
      actor_id: o.actorId ?? null, actor_name: actor.data ? (actor.data.full_name || actor.data.email) : null,
      method: o.method ?? null, model: o.model ?? null, details: o.details ?? {},
    })
    if (error) console.error('statement_read_log could not be written:', error.message)
  } catch (e) { console.error('statement_read_log could not be written:', (e as Error).message) }
}
