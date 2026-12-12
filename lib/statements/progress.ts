/** The statement's journey as six plain stages, worked out from what is already stored (no new data). Pure: the page passes the facts. */
export type StageState = 'done' | 'current' | 'todo' | 'failed' | 'warn'
export type Stage = { key: string; label: string; state: StageState; when: string | null; who: string | null; detail: string; next: string }
export type ProgressInput = {
  file: { status: string; filed: string | null; created_at: string; row_count: number | null; error: string | null }
  attempt: { status: string; started_at: string; finished_at: string | null; source: string | null; trigger_label: string | null; exceptions_published: number | null; error: string | null } | null
  uploadedBy: string | null
  triggeredBy: string | null
  context: string                       // "Distributor · period", shown under Uploaded
  saved: { withChemist: number; floating: number; noProduct: number }
  heldBack: number                      // lines still waiting for a person
  canResolve: boolean
}
export type Progress = { stages: Stage[]; currentIndex: number; next: string; failed: boolean }

const n = (v: number) => v.toLocaleString('en-IN')
export function duration(a: string, b: string | null): string | null {
  if (!b) return null
  const s = Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000))
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ''}` : `${Math.floor(m / 60)} h ${m % 60} min`
}
const SOURCE: Record<string, string> = { manual: 'a person', upload: 'upload', agent: 'the import agent', webhook: 'automatic receipt', schedule: 'a schedule', retry: 'a retry', reprocess: 'a re-run' }

export function statementProgress(i: ProgressInput): Progress {
  const { file, attempt } = i
  const rows = file.row_count ?? 0
  const failed = file.status === 'failed'
  const processing = file.status === 'processing'
  const read = !failed && !processing && rows > 0 && ['extracted', 'needs_review'].includes(file.status)
  const saved = i.saved.withChemist + i.saved.floating + i.saved.noProduct
  const decided = attempt?.exceptions_published != null ? Math.max(0, attempt.exceptions_published - i.heldBack) : 0
  const total = attempt?.exceptions_published != null ? Math.max(attempt.exceptions_published, i.heldBack) : i.heldBack
  const complete = read && i.heldBack === 0

  const s: Stage[] = []
  s.push({ key: 'uploaded', label: 'Uploaded', state: 'done', when: file.created_at, who: i.uploadedBy ? `Uploaded by ${i.uploadedBy}` : null, detail: i.context, next: 'Nothing to do' })
  s.push(failed
    ? { key: 'read', label: 'Read', state: 'failed', when: attempt?.finished_at ?? attempt?.started_at ?? null, who: null, detail: file.error || attempt?.error || 'The import did not finish. Nothing was saved.', next: 'Retry or upload again' }
    : processing
      ? { key: 'read', label: 'Read', state: 'current', when: attempt?.started_at ?? null, who: i.triggeredBy ? `Started by ${i.triggeredBy}` : attempt?.trigger_label ?? null, detail: 'Reading the file now', next: 'Wait a moment' }
      : read
        ? { key: 'read', label: 'Read', state: 'done', when: attempt?.finished_at ?? null, who: attempt ? `Read by ${i.triggeredBy ?? SOURCE[attempt.source ?? ''] ?? 'the app'}` : null, detail: `${n(rows)} rows${attempt && duration(attempt.started_at, attempt.finished_at) ? ` · took ${duration(attempt.started_at, attempt.finished_at)}` : ''}`, next: 'Nothing to do' }
        : { key: 'read', label: 'Read', state: 'current', when: null, who: null, detail: 'Not read yet', next: 'Extract the statement' })
  s.push(!read
    ? { key: 'checked', label: 'Checked', state: 'todo', when: null, who: null, detail: 'After reading', next: 'Waiting for the read' }
    : file.error
      ? { key: 'checked', label: 'Checked', state: 'warn', when: attempt?.finished_at ?? null, who: 'Automatic checks', detail: file.error, next: 'Look at the warning' }
      : { key: 'checked', label: 'Checked', state: 'done', when: attempt?.finished_at ?? null, who: 'Automatic checks', detail: 'No warnings raised', next: 'Nothing to do' })
  s.push(!read
    ? { key: 'ledger', label: 'Saved to sales ledger', state: 'todo', when: null, who: null, detail: 'After reading', next: 'Waiting for the read' }
    : { key: 'ledger', label: 'Saved to sales ledger', state: 'done', when: attempt?.finished_at ?? null, who: 'Automatic matching',
        detail: `${n(saved)} saved (${n(i.saved.withChemist)} with chemist, ${n(i.saved.floating)} floating${i.saved.noProduct ? `, ${n(i.saved.noProduct)} product not in list` : ''})${i.heldBack ? ` · ${n(i.heldBack)} held back` : ''}`, next: 'Nothing to do' })
  s.push(!read
    ? { key: 'exceptions', label: 'Exceptions resolved', state: 'todo', when: null, who: null, detail: 'After saving', next: 'Waiting for the read' }
    : i.heldBack > 0
      ? { key: 'exceptions', label: 'Exceptions resolved', state: 'current', when: null, who: 'Sales operations', detail: `${n(decided)} of ${n(total)} decided`, next: i.canResolve ? `Resolve ${n(i.heldBack)} exception${i.heldBack === 1 ? '' : 's'}` : `${n(i.heldBack)} waiting for someone with exceptions access` }
      : { key: 'exceptions', label: 'Exceptions resolved', state: 'done', when: null, who: null, detail: total > 0 ? `All ${n(total)} decided` : 'None needed', next: 'Nothing to do' })
  s.push(complete
    ? { key: 'complete', label: 'Complete', state: 'done', when: null, who: null, detail: i.file.filed === 'processed' ? 'Filed as processed' : 'Every line is decided', next: 'Nothing to do' }
    : { key: 'complete', label: 'Complete', state: 'todo', when: null, who: null, detail: 'Filed as processed once every line is decided', next: read ? 'Waiting for exceptions' : 'Waiting for the read' })

  const currentIndex = s.findIndex(x => x.state === 'failed' || x.state === 'current')
  const idx = currentIndex === -1 ? s.length - 1 : currentIndex
  return { stages: s, currentIndex: idx, next: complete ? 'Nothing to do. This statement is complete.' : s[idx].next, failed }
}
