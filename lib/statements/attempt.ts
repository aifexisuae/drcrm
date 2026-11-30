import 'server-only'
import { chunk, mapPool } from '../parallel'

// Statement processing attempts (see migration 31). An extraction is staged under an attempt id and then published in one
// database transaction; nothing a person can see changes before that, and a failure leaves the prior result alone.
// These functions take the service-role client. They need only .rpc() and .from().insert(), so tests can supply a stand-in.

type Err = { message: string } | null
export type AttemptDb = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: Err }>
  from: (table: string) => { insert: (rows: Record<string, unknown>[]) => PromiseLike<{ error: Err }> }
}

export type AttemptSource = 'manual' | 'upload' | 'agent' | 'webhook' | 'schedule' | 'retry' | 'reprocess'

export type BeginResult =
  | { state: 'started'; id: string; kind: 'new' | 'retry' }
  | { state: 'already_running'; id: string; startedAt: string | null; source: string | null }
  | { state: 'already_done'; id: string | null }

export async function beginAttempt(db: AttemptDb, o: {
  orgId: string; fileId: string; source: AttemptSource; userId: string | null; label: string | null; params: Record<string, unknown>
}): Promise<BeginResult> {
  const { data, error } = await db.rpc('begin_statement_attempt', {
    p_org: o.orgId, p_file: o.fileId, p_source: o.source, p_user: o.userId, p_label: o.label, p_params: o.params,
  })
  if (error) throw new Error(error.message)
  const r = data as { state: string; attempt_id?: string; kind?: 'new' | 'retry'; started_at?: string; source?: string }
  if (r.state === 'started') return { state: 'started', id: r.attempt_id!, kind: r.kind ?? 'new' }
  if (r.state === 'already_running') return { state: 'already_running', id: r.attempt_id!, startedAt: r.started_at ?? null, source: r.source ?? null }
  return { state: 'already_done', id: r.attempt_id ?? null }
}

export type Staged = {
  lines: Record<string, unknown>[]
  exceptions: Record<string, unknown>[]
  /** Learned product names: applied to the product list only together with the rows. */
  aliases: { product_id: string; add: string[] }[]
  status: 'extracted' | 'needs_review'
  note: string
  counts: Record<string, unknown>
  /** The row-by-row account of the file (statement_source_rows). Published with the lines. */
  sourceRows?: Record<string, unknown>[]
}

/** Writes the rows to the holding tables, then publishes them all at once. Throws on any failure; the caller then calls failAttempt. */
export async function stageAndPublish(db: AttemptDb, attemptId: string, s: Staged, opts: { size?: number; pool?: number } = {}) {
  const size = opts.size ?? 500
  const pool = opts.pool ?? 4
  const put = async (table: string, rows: Record<string, unknown>[]) => {
    for (let i = 0; i < rows.length; i += size * pool) {
      await mapPool(chunk(rows.slice(i, i + size * pool), size), pool, async part => {
        const { error } = await db.from(table).insert(part.map(r => ({ ...r, attempt_id: attemptId })))
        if (error) throw new Error(error.message)
      })
      await db.rpc('touch_statement_attempt', { p_attempt: attemptId })
    }
  }
  await put('statement_lines_stage', s.lines)
  await put('match_exceptions_stage', s.exceptions)
  const src = s.sourceRows ?? []
  await put('statement_source_rows_stage', src)
  const { data, error } = await db.rpc('publish_statement_attempt', {
    p_attempt: attemptId, p_status: s.status, p_lines: s.lines.length, p_exceptions: s.exceptions.length,
    p_note: s.note, p_counts: s.counts, p_aliases: s.aliases, p_sources: src.length,
  })
  if (error) throw new Error(error.message)
  return data as { state: 'published' | 'already_published'; rows: number; exceptions: number }
}

/** Ends an attempt that did not publish. Never throws: the reaper closes it later if even this call fails. */
export async function failAttempt(db: AttemptDb, attemptId: string, reason: string): Promise<void> {
  try { await db.rpc('fail_statement_attempt', { p_attempt: attemptId, p_reason: reason, p_state: 'failed' }) } catch { /* the stale-attempt sweep will close it */ }
}

/** Closes attempts that went quiet. Called from the scheduler tick and when a statement screen opens. */
export async function reapStale(db: AttemptDb, orgId: string | null, fileId: string | null = null): Promise<number> {
  const { data } = await db.rpc('reap_stale_statement_attempts', { p_org: orgId, p_minutes: 10, p_file: fileId })
  return Number(data ?? 0)
}
