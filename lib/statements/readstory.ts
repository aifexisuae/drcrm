/** The statement read log as readable stories, grouped per file, plus its CSV. Pure: the page passes the stored rows. */
export type ReadEvent = 'uploaded' | 'duplicate' | 'read' | 'read_failed' | 'extracted' | 'extract_failed' | 'cleared' | 'deleted'
export type LogRow = {
  id: number; at: string; event: ReadEvent; file_id: string | null; sha256: string | null; filename: string
  distributor_name: string | null; period_start: string | null; period_end: string | null
  actor_name: string | null; method: string | null; model: string | null; details: Record<string, any> | null   // eslint-disable-line @typescript-eslint/no-explicit-any
}
export type Cat = { lines: number; value: number }
export type Cats = { commissionable: Cat; no_doctor: Cat; floating: Cat; no_product: Cat }

export const EVENT_LABEL: Record<ReadEvent, string> = {
  uploaded: 'Uploaded', duplicate: 'Same file refused', read: 'PDF read', read_failed: 'PDF read failed',
  extracted: 'Extracted', extract_failed: 'Extract failed', cleared: 'Cleared', deleted: 'Deleted',
}
const METHOD: Record<string, string> = { direct: 'a built-in layout (no AI)', profile: 'a saved layout (no AI)', learned: 'a newly learned layout', ai: 'AI' }
const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN')
const m2 = (v: unknown, cur?: string) => `${cur ? cur + ' ' : ''}${Number(v ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`
const by = (r: LogRow) => (r.actor_name ? ` by ${r.actor_name}` : '')

/** The model named in a read note, e.g. "Read from the page images (anthropic/claude-haiku-5-5)…". */
export function modelFromNote(note: string | null | undefined): string | null {
  const x = /page images \(([^)]+)\)/.exec(note ?? '')
  return x ? x[1] : null
}
export function categoriesOf(d: LogRow['details']): Cats | null {
  const c = d?.categories
  if (!c) return null
  const f = (k: string): Cat => ({ lines: Number(c[k]?.lines ?? 0), value: Number(c[k]?.value ?? 0) })
  return { commissionable: f('commissionable'), no_doctor: f('no_doctor'), floating: f('floating'), no_product: f('no_product') }
}

export function storyOf(r: LogRow): string {
  const d = r.details ?? {}
  switch (r.event) {
    case 'uploaded': return `Uploaded${by(r)}${d.backfilled ? ' (recorded from earlier history)' : ''}.`
    case 'duplicate': return `The same file was uploaded again${by(r)} and was refused, because it already exists${d.existing ? ` as "${d.existing}"` : ''}. Nothing was changed.`
    case 'read': {
      const model = r.model ?? modelFromNote(d.note)
      const pages = /page images/i.test(String(d.note ?? ''))
      return `PDF read${by(r)} with ${pages ? 'page images' : (METHOD[r.method ?? ''] ?? r.method ?? 'the reader')}${model ? ` (${model})` : ''}: ${n(d.rows)} rows found.${/they match/i.test(String(d.note ?? '')) ? ' The rows add up to the total printed on the statement.' : ''}`
    }
    case 'read_failed': return `Reading the PDF failed${by(r)}: ${String(d.error ?? 'unknown reason').slice(0, 300)}`
    case 'extracted': {
      const c = categoriesOf(d), cur = d.currency as string | undefined
      const cat = c ? ` A (commissionable): ${n(c.commissionable.lines)} lines, ${m2(c.commissionable.value, cur)}. B (no doctor): ${n(c.no_doctor.lines)}, ${m2(c.no_doctor.value, cur)}. C (floating): ${n(c.floating.lines)}, ${m2(c.floating.value, cur)}. D (product not in list): ${n(c.no_product.lines)}.` : ''
      const rows = d.lines ?? d.rows
      const extra = [d.exception ? `${n(d.exception)} held back for review` : '', d.skipped ? `${n(d.skipped)} skipped` : '', d.repeated ? `${n(d.repeated)} repeated` : '', d.alreadyImported ? `${n(d.alreadyImported)} already imported before` : ''].filter(Boolean).join(', ')
      return `Extracted${by(r)}: ${n(rows)} lines saved.${cat}${extra ? ' ' + extra[0].toUpperCase() + extra.slice(1) + '.' : ''}`
    }
    case 'extract_failed': return `Extraction failed${by(r)}: ${String(d.error ?? 'unknown reason').slice(0, 300)}`
    case 'cleared': return `Cleared${by(r)}: ${n(d.lines)} extracted lines removed. The file was kept.`
    case 'deleted': return `Deleted${by(r)} with ${n(d.lines)} extracted lines. The file is gone; this log stays.`
  }
}

export type Run = {
  at: string; method: string | null; model: string | null; rows: number; cats: Cats | null; held: number; skipped: number; already: number; by: string | null
  total: 'match' | 'mismatch' | null
}
export type FileStory = { key: string; filename: string; distributor: string | null; period: string | null; events: LogRow[]; runs: Run[]; uploads: number; changed: boolean; last: string }

function totalCheck(note: unknown): Run['total'] {
  const s = String(note ?? '')
  if (/rows add up to [\d,.]+ but the statement prints/i.test(s)) return 'mismatch'
  if (/they match|matches the (total|totals|report)|proved against the report's/i.test(s)) return 'match'
  return null
}

/** One story per file: all its events in time order, and one row per extraction so two uploads can be compared line by line. */
export function groupByFile(rows: LogRow[]): FileStory[] {
  const map = new Map<string, LogRow[]>()
  for (const r of rows) {
    const k = r.sha256 || r.file_id || r.filename
    map.set(k, [...(map.get(k) ?? []), r])
  }
  const out: FileStory[] = []
  for (const [key, list] of map) {
    const events = [...list].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
    const runs: Run[] = []
    let lastRead: LogRow | null = null
    for (const e of events) {
      if (e.event === 'read') lastRead = e
      if (e.event === 'uploaded') lastRead = null
      if (e.event !== 'extracted') continue
      const d = e.details ?? {}
      const rd = lastRead
      runs.push({
        at: e.at, method: rd?.method ?? null, model: rd?.model ?? modelFromNote(rd?.details?.note) ?? modelFromNote(d.readNote),
        rows: Number(d.lines ?? d.rows ?? 0), cats: categoriesOf(d), held: Number(d.exception ?? d.exceptions ?? 0), skipped: Number(d.skipped ?? 0), already: Number(d.alreadyImported ?? 0),
        by: e.actor_name, total: totalCheck(rd?.details?.note ?? d.readNote),
      })
    }
    const a = runs.map(r => r.cats?.commissionable.value).filter((v): v is number => v !== undefined)
    const newest = events[events.length - 1], first = events[0]
    out.push({
      key, filename: newest.filename, distributor: newest.distributor_name,
      period: first.period_start && first.period_end ? `${first.period_start} to ${first.period_end}` : null,
      events, runs, uploads: events.filter(e => e.event === 'uploaded').length,
      changed: new Set(a.map(v => v.toFixed(2))).size > 1 || new Set(runs.map(r => r.rows)).size > 1,
      last: newest.at,
    })
  }
  return out.sort((x, y) => y.last.localeCompare(x.last))
}

/** Rows for a CSV download (header first, oldest event first). */
export function logToRows(rows: LogRow[]): unknown[][] {
  const out: unknown[][] = [['time_utc', 'file', 'distributor', 'period', 'event', 'by', 'method', 'model', 'rows', 'A_lines', 'A_value', 'B_lines', 'B_value', 'C_lines', 'C_value', 'D_lines', 'D_value', 'held_back', 'skipped', 'already_imported', 'story']]
  for (const r of [...rows].sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)) {
    const d = r.details ?? {}, c = categoriesOf(d)
    out.push([r.at, r.filename, r.distributor_name, r.period_start ? `${r.period_start} to ${r.period_end}` : '', EVENT_LABEL[r.event], r.actor_name, r.method, r.model ?? modelFromNote(d.note),
      d.lines ?? d.rows ?? '', c?.commissionable.lines ?? '', c?.commissionable.value ?? '', c?.no_doctor.lines ?? '', c?.no_doctor.value ?? '', c?.floating.lines ?? '', c?.floating.value ?? '', c?.no_product.lines ?? '', c?.no_product.value ?? '',
      d.exception ?? d.exceptions ?? '', d.skipped ?? '', d.alreadyImported ?? '', storyOf(r)])
  }
  return out
}
