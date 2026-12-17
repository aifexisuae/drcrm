// Pure logic of the import agent: which rule a file falls under, and which statement period it covers.
// No framework or database imports, so it is unit tested on its own.
import { isIP } from 'node:net'
import { isBlockedName, isPublicAddress } from './netguard'

export type RemoteItem = {
  /** Stable identity of the remote file, so the same file is never fetched twice. */
  externalId: string
  filename: string
  size: number | null
  receivedAt: string | null          // ISO timestamp (email date, file modified time)
  sender?: string | null
  subject?: string | null
  folder?: string | null
}

export type PeriodMode = 'previous_month' | 'current_month' | 'from_filename' | 'from_content' | 'from_received_month'
export type Autonomy = 'stage' | 'read' | 'extract'

export type Rule = {
  id: string; name: string; priority: number; enabled: boolean
  match_sender: string | null; match_subject: string | null; match_filename: string | null; match_folder: string | null
  distributor_id: string | null; kind: 'invoice' | 'stock_sale'; value_basis: 'ptr' | 'nrv' | 'statement'
  period_mode: PeriodMode; autonomy: Autonomy; allow_ai: boolean
}

export { globMatch } from './glob'
import { globMatch } from './glob'

/** The first enabled rule (lowest priority number first) whose every filled-in matcher matches the file. */
export function pickRule(rules: Rule[], item: RemoteItem): Rule | null {
  const sorted = [...rules].filter(r => r.enabled).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name))
  for (const r of sorted) {
    if (globMatch(r.match_sender, item.sender) && globMatch(r.match_subject, item.subject) && globMatch(r.match_filename, item.filename) && globMatch(r.match_folder, item.folder)) return r
  }
  return null
}

// ---------- which distributor sent a file ----------

export type DistributorHint = { id: string; name: string; aliases?: string[] | null }
export type Detected = { ok: true; id: string; name: string; how: string } | { ok: false; reason: string }
const squash = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `

/** The distributors whose name or alias is printed in `haystack` (whole words), each with the longest phrase that matched. Nested hits (a short name inside a longer one) keep only the longer. */
function namesIn(haystack: string, dists: DistributorHint[]): { d: DistributorHint; phrase: string }[] {
  const h = squash(haystack)
  const hits: { d: DistributorHint; phrase: string }[] = []
  for (const d of dists) {
    let best = ''
    for (const raw of [d.name, ...(d.aliases ?? [])]) {
      const phrase = squash(raw)
      if (phrase.trim().length < 4) continue
      if (h.includes(phrase) && phrase.length > best.length) best = phrase
    }
    if (best) hits.push({ d, phrase: best })
  }
  return hits.filter(a => !hits.some(b => b !== a && b.phrase.length > a.phrase.length && b.phrase.includes(a.phrase)))
}

/**
 * Works out which distributor a statement is from, by what the file prints at its top, then by sender, subject and file name.
 * Never guesses: it answers only when exactly one distributor fits.
 */
export function detectDistributor(text: string | null | undefined, item: { filename: string; sender?: string | null; subject?: string | null }, dists: DistributorHint[]): Detected {
  const head = (text ?? '').slice(0, 1500)
  const inText = namesIn(head, dists)
  if (inText.length === 1) return { ok: true, id: inText[0].d.id, name: inText[0].d.name, how: 'detected from the name printed on the file' }
  if (inText.length > 1) return { ok: false, reason: `The file names more than one distributor (${inText.map(x => x.d.name).join(', ')}), so it was not decided automatically. Choose the distributor on the statement screen.` }
  const meta = namesIn([item.sender, item.subject, item.filename].filter(Boolean).join(' '), dists)
  if (meta.length === 1) return { ok: true, id: meta[0].d.id, name: meta[0].d.name, how: 'detected from the sender, subject or file name' }
  if (meta.length > 1) return { ok: false, reason: `The sender, subject and file name point to more than one distributor (${meta.map(x => x.d.name).join(', ')}), so it was not decided automatically.` }
  return { ok: false, reason: 'No distributor name printed on the file matches your distributors. Add the distributor, or add the name printed on the statement as an alias of it, then retry.' }
}

// ---------- periods ----------

export type Period = { start: string; end: string; how: string }
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const month = (y: number, m: number, how: string): Period => ({ start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(lastDay(y, m))}`, how })
const yr = (s: string) => { const n = Number(s); return s.length === 2 ? 2000 + n : n }

function monthOfDate(iso: string | null | undefined, now: Date): { y: number; m: number } {
  const d = iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso) : now
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }
}

/** A calendar month named in a file name: 2026-10, 2026_10, 202610, Oct-26, Oct 2026, October2026. */
export function periodFromFilename(name: string): Period | null {
  const base = name.replace(/\.[A-Za-z0-9]+$/, '')
  let m = /(?:^|[^0-9])(20\d{2})[-_. ]?(0[1-9]|1[0-2])(?![0-9])/.exec(base)
  if (m) return month(Number(m[1]), Number(m[2]), `month ${m[1]}-${m[2]} named in the file name`)
  m = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-_. ]*((?:20)?\d{2})(?![0-9])/i.exec(base)
  if (m) return month(yr(m[2]), MONTHS.indexOf(m[1].toLowerCase()) + 1, `month ${m[1]} ${m[2]} named in the file name`)
  return null
}

function dateParts(s: string): { y: number; m: number; d: number } | null {
  let m = /^(\d{1,2})[-\/. ]([A-Za-z]{3})[a-z]*[-\/. ](\d{2,4})$/.exec(s.trim())
  if (m) { const mi = MONTHS.indexOf(m[2].toLowerCase()); return mi < 0 ? null : { d: Number(m[1]), m: mi + 1, y: yr(m[3]) } }
  m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/.exec(s.trim())
  if (m) return { d: Number(m[1]), m: Number(m[2]), y: yr(m[3]) }       // day first
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim())
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null
}
const valid = (p: { y: number; m: number; d: number }) => p.m >= 1 && p.m <= 12 && p.d >= 1 && p.d <= lastDay(p.y, p.m)
const iso = (p: { y: number; m: number; d: number }) => `${p.y}-${pad(p.m)}-${pad(p.d)}`

/** The period a report prints about itself, e.g. "From date 01-Oct-26 to date 31-Oct-26" or "Period: 01/10/2026 - 31/10/2026". */
export function periodFromContent(text: string): Period | null {
  const head = text.slice(0, 6000)
  const D = '(\\d{1,2}[-/. ][A-Za-z]{3}[a-z]*[-/. ]\\d{2,4}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})'
  const re = new RegExp(`(?:from(?:\\s+date)?|period|between)?\\s*:?\\s*${D}\\s*(?:to(?:\\s+date)?|[-–—]|till|until|and)\\s*${D}`, 'i')
  const m = re.exec(head)
  if (!m) return null
  const a = dateParts(m[1]), b = dateParts(m[2])
  if (!a || !b || !valid(a) || !valid(b) || iso(b) < iso(a)) return null
  return { start: iso(a), end: iso(b), how: `period ${iso(a)} to ${iso(b)} printed in the file` }
}

/** The period for a file under a rule, or null with the reason it could not be worked out. `text` is the file's own text, used by from_content and, as a second try, by from_filename. */
export function derivePeriod(mode: PeriodMode, o: { filename: string; receivedAt: string | null; text?: string | null; now?: Date }): { period: Period | null; why?: string } {
  const now = o.now ?? new Date()
  if (mode === 'from_filename') {
    const p = periodFromFilename(o.filename) ?? (o.text ? periodFromContent(o.text) : null)
    return p ? { period: p } : { period: null, why: `No month could be read from the file name “${o.filename}”${o.text ? ' or from a period printed in the file' : ''}.` }
  }
  if (mode === 'from_content') {
    if (!o.text) return { period: null, why: 'The file has no readable text to take the period from.' }
    const p = periodFromContent(o.text) ?? periodFromFilename(o.filename)
    return p ? { period: p } : { period: null, why: 'The file does not print a period (from – to) that could be read.' }
  }
  const { y, m } = monthOfDate(o.receivedAt, now)
  if (mode === 'from_received_month') return { period: month(y, m, `the month the file arrived (${y}-${pad(m)})`) }
  if (mode === 'current_month') return { period: month(y, m, `the current month (${y}-${pad(m)})`) }
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1
  return { period: month(py, pm, `the month before the file arrived (${py}-${pad(pm)})`) }
}

// ---------- scheduling ----------

export const isDue = (s: { enabled: boolean; next_run_at: string | null }, now = new Date()) => s.enabled && (!s.next_run_at || Date.parse(s.next_run_at) <= now.getTime())
export const nextRunAt = (intervalMinutes: number, from = new Date()) => new Date(from.getTime() + intervalMinutes * 60_000).toISOString()

/** What an item does after it is stored, given the rule's autonomy. Extraction only happens when every check passed. */
export function nextStep(autonomy: Autonomy, isPdf: boolean): ('read' | 'extract')[] {
  if (autonomy === 'stage') return []
  if (autonomy === 'read') return isPdf ? ['read'] : []
  return isPdf ? ['read', 'extract'] : ['extract']
}

// ---------- source configuration ----------

export type SourceType = 'imap' | 'sftp' | 'gdrive' | 'webhook' | 'local'
export const SOURCE_LABEL: Record<SourceType, string> = { imap: 'Email inbox (IMAP)', sftp: 'SFTP folder', gdrive: 'Google Drive folder', webhook: 'Upload endpoint (webhook)', local: 'Uploads from people' }

const host = (s: string) => /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(s) && !isBlockedName(s) && (!isIP(s) || isPublicAddress(s))
/** Validates the non-secret settings of a source and returns them cleaned, or the reason they are not acceptable. */

const folder = (v: string) => { const f = v.trim().replace(/\\/g, '/'); return f.length <= 150 && !f.includes('..') && !/[\u0000-\u001f]/.test(f) ? f : null }
/** Where handled files are moved, or "" to leave them where they are. */
function moveCfg(g: (k: string) => string, raw: Record<string, string | undefined>): { ok: true; cfg: Record<string, string | boolean> } | { ok: false; error: string } {
  const processed = folder(g('move_processed')), review = folder(g('move_review'))
  if (processed === null || review === null) return { ok: false, error: 'A folder name cannot contain “..” and must be under 150 characters.' }
  if (processed && review && processed === review) return { ok: false, error: 'Use a different folder for files that need review.' }
  return { ok: true, cfg: { move_processed: processed, move_review: review, month_folders: raw.month_folders === 'on' } }
}
const okZone = (z: string) => { try { new Intl.DateTimeFormat('en-CA', { timeZone: z }); return !!z } catch { return false } }
export function cleanConfig(type: SourceType, raw: Record<string, string | undefined>): { ok: true; config: Record<string, string | number | boolean> } | { ok: false; error: string } {
  const g = (k: string) => (raw[k] ?? '').trim()
  if (type === 'imap') {
    if (!host(g('host'))) return { ok: false, error: 'Enter the mail server’s public host name, for example imap.gmail.com.' }
    const port = g('port') ? Number(g('port')) : 993
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'The port must be a number from 1 to 65535.' }
    if (!g('user')) return { ok: false, error: 'Enter the mailbox user name.' }
    const mv = moveCfg(g, raw); if (!mv.ok) return mv
    return { ok: true, config: { host: g('host'), port, user: g('user'), mailbox: g('mailbox') || 'INBOX', secure: raw.secure !== 'off', lookback_days: Math.min(60, Math.max(1, Number(g('lookback_days')) || 14)), today_only: raw.today_only === 'on', timezone: okZone(g('timezone')) ? g('timezone') : 'Asia/Kolkata', mark_seen: raw.mark_seen === 'on', ...mv.cfg } }
  }
  if (type === 'sftp') {
    if (!host(g('host'))) return { ok: false, error: 'Enter the SFTP server’s public host name.' }
    const port = g('port') ? Number(g('port')) : 22
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'The port must be a number from 1 to 65535.' }
    if (!g('user')) return { ok: false, error: 'Enter the SFTP user name.' }
    const dir = g('directory') || '/'
    if (dir.includes('..')) return { ok: false, error: 'The folder cannot contain “..”.' }
    const mv = moveCfg(g, raw); if (!mv.ok) return mv
    return { ok: true, config: { host: g('host'), port, user: g('user'), directory: dir, recursive: raw.recursive === 'on', ...mv.cfg } }
  }
  if (type === 'gdrive') {
    const id = g('folder_id')
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) return { ok: false, error: 'Enter the Google Drive folder ID (the last part of the folder’s web address).' }
    return { ok: true, config: { folder_id: id } }
  }
  return { ok: true, config: {} }
}
