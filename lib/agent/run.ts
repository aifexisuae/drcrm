import 'server-only'
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptSecret } from '@/lib/crypto'
import { runAI } from '@/lib/ai/router'
import { pdfToText } from '@/lib/statements/pdf-read'
import { kindOf, readTable } from '@/lib/statements/read'
import { buildMapping } from '@/lib/statements/mapping'
import { extractFile, readPdfFile, storeStatement, BUCKET, type FileRow } from '@/lib/statements/pipeline'
import type { SsBasis } from '@/lib/statements/stocksale'
import { derivePeriod, detectDistributor, nextRunAt, nextStep, periodFromContent, periodFromFilename, pickRule, type Period, type RemoteItem, type Rule, type SourceType } from './rules'
import { CLASSIFY_SYSTEM, classifyPrompt, parseDistributor, parseProposal } from './classify'
import { openConnector } from './connectors'
import { MAX_FETCH_BYTES, type Secret } from './connectors/types'
import { makeTrace, type Trace } from './trace'
import { moveDestination, folderFor, monthOf, type FileCfg } from './filing'
import { fileInApp } from '@/lib/statements/filing'
import { randomUUID } from 'node:crypto'

// The import agent. It acts without a signed-in person, so every database call here uses the service client and is scoped to the
// source's organisation. Who may configure it is decided by the screens (agent.manage); what it may do on its own is decided by each rule's autonomy.

const TIME_BUDGET_MS = 110_000
const MAX_ATTEMPTS = 3
const STALE_RUN_MS = 15 * 60_000

export type Source = {
  id: string; org_id: string; name: string; type: SourceType; config: Record<string, unknown>
  enabled: boolean; interval_minutes: number; max_files_per_run: number; ai_fallback: boolean
}
export type ItemStatus = 'staged' | 'read' | 'extracted' | 'needs_review' | 'duplicate' | 'skipped' | 'failed'
export type Outcome = { status: ItemStatus; reason?: string; fileId?: string; ruleId?: string | null; detail?: Record<string, unknown> }
type Dist = { id: string; name: string; statement_map: unknown; aliases: string[] | null }
type Ctx = { admin: SupabaseClient; org: { id: string; reporting_currency: string }; source: Source; rules: Rule[]; distributors: Dist[]; aiEnabled: boolean; uploadedBy?: string | null }
/** Moves the original on its source once the outcome is known. Returns what happened, or null when there is nothing to move. */
export type Mover = (o: Outcome) => Promise<{ state: 'ok' | 'warn'; msg: string } | null>

const noTrace: Trace = { emit: async () => undefined, finish: async () => undefined, tokensSince: async () => 0 }

const out = (status: ItemStatus, reason?: string, extra: Partial<Outcome> = {}): Outcome => ({ status, reason, ...extra })

// ---------------------------------------------------------------- one file

async function textOf(buf: Buffer, filename: string): Promise<string> {
  try {
    if (kindOf(filename) === 'pdf') return await pdfToText(buf)
    const rows = await readTable(buf, filename)
    return rows.slice(0, 40).map(r => r.map(c => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? ''))).join(' ')).join('\n')
  } catch { return '' }
}

export async function handleFile(ctx: Ctx, item: RemoteItem, buf: Buffer, contentType?: string, trace: Trace = noTrace, mover?: Mover): Promise<Outcome> {
  let o: Outcome
  try { o = await handleFileSteps(ctx, item, buf, contentType, trace) } catch (e) { await trace.emit('result', 'fail', (e as Error).message.slice(0, 200)); throw e }
  // Filing: the original on its source (if it can be moved) and the copy the app holds (once the lines are extracted).
  const parts: { state: 'ok' | 'warn'; msg: string }[] = []
  try { const r = await mover?.(o); if (r) parts.push(r) } catch (e) { parts.push({ state: 'warn', msg: 'Could not move the original: ' + (e as Error).message.slice(0, 150) }) }
  if (o.fileId && o.status === 'extracted') { const r = await fileInApp(ctx.admin, o.fileId, 'processed'); parts.push({ state: r.ok ? 'ok' : 'warn', msg: r.message }) }
  if (parts.length) await trace.emit('move', parts.some(p => p.state === 'warn') ? 'warn' : 'ok', parts.map(p => p.msg).join('; '))
  await trace.finish(o)
  return o
}

async function handleFileSteps(ctx: Ctx, item: RemoteItem, buf: Buffer, contentType: string | undefined, trace: Trace): Promise<Outcome> {
  const { admin, org, source } = ctx
  const type = kindOf(item.filename)
  if (type === 'unsupported') return out('skipped', 'Not a CSV, XLSX or PDF file.')
  let text: string | null = null
  const fileText = async () => (text ??= await textOf(buf, item.filename))

  await trace.emit('rule', 'running')
  let rule = pickRule(ctx.rules, item)
  let explicit: Period | null = null
  let how = ''
  if (rule) { await trace.emit('rule', 'ok', `Rule “${rule.name}”`); if (rule.distributor_id) await trace.emit('ai', 'skip', 'Not needed') }
  else await trace.emit('rule', 'warn', 'No rule matched this file')
  if (!rule && source.ai_fallback && ctx.aiEnabled) {
    const aiStart = new Date()
    await trace.emit('ai', 'running', 'Asking the AI which distributor this is')
    // No rule matched: the AI may propose the distributor and the type. Never the period, which must be printed in the file or its name. Always staged for a person.
    const dists = ctx.distributors.map(d => ({ id: d.id, name: d.name }))
    const r = await runAI({ orgId: org.id, userId: null, purpose: 'agent_classify', light: true, messages: [{ role: 'system', content: CLASSIFY_SYSTEM }, { role: 'user', content: classifyPrompt({ ...item, text: await fileText(), distributors: dists }) }] })
    const prop = r.ok ? parseProposal(r.text ?? '', dists) : null
    await trace.emit('ai', prop ? 'ok' : 'warn', prop ? `Proposed ${prop.distributor_name}` : 'The AI could not tell', { tokens: await trace.tokensSince(aiStart) })
    explicit = periodFromFilename(item.filename) ?? periodFromContent(await fileText())
    if (prop && explicit) {
      rule = { id: '', name: 'AI proposal', priority: 9999, enabled: true, match_sender: null, match_subject: null, match_filename: null, match_folder: null, distributor_id: prop.distributor_id, kind: prop.kind, value_basis: 'ptr', period_mode: 'from_filename', autonomy: 'stage', allow_ai: false }
      how = `AI proposed ${prop.distributor_name} / ${prop.kind === 'stock_sale' ? 'stock and sale' : 'invoices'}; ${explicit.how}`
    } else {
      return out('needs_review', prop ? `The AI recognised the distributor (${prop.distributor_name}) but the file does not state its period, so nothing was imported. Use Manual upload on the Import agent page to choose the month yourself.` : 'No rule matched and the AI could not tell which distributor this is. Use Manual upload on the Import agent page to choose the distributor and month yourself.')
    }
  }
  if (!rule) { await trace.emit('ai', 'skip', source.ai_fallback ? 'AI is not set up' : 'AI fallback is off'); return out('skipped', 'No rule matched this file. Add a rule for it, then retry.') }
  const ruleId = rule.id || null

  let period = explicit
  if (!period) {
    const d = derivePeriod(rule.period_mode, { filename: item.filename, receivedAt: item.receivedAt, text: rule.period_mode === 'from_content' || rule.period_mode === 'from_filename' ? await fileText() : null })
    if (!d.period) return out('needs_review', `${d.why} Nothing was imported: use Manual upload on the Import agent page to choose the distributor and month for this file yourself.`, { ruleId })
    period = d.period
  }

  let distributorId = rule.distributor_id
  let found = ''
  if (!distributorId) {
    const det = detectDistributor(await fileText(), item, ctx.distributors)
    if (det.ok) {
      distributorId = det.id
      found = `; distributor ${det.name} ${det.how}`
      await trace.emit('ai', 'skip', `Distributor read from the file: ${det.name}`)
    } else if (rule.allow_ai && ctx.aiEnabled) {
      // The names on the file did not settle it. The AI may point to one of the organisation's own distributors; the answer is checked against that list.
      const aiStart = new Date()
      await trace.emit('ai', 'running', 'Asking the AI which distributor this is')
      const dists = ctx.distributors.map(d => ({ id: d.id, name: d.name }))
      const r = await runAI({ orgId: org.id, userId: null, purpose: 'agent_classify', light: true, messages: [{ role: 'system', content: CLASSIFY_SYSTEM }, { role: 'user', content: classifyPrompt({ ...item, text: await fileText(), distributors: dists }) }] })
      const pick = r.ok ? parseDistributor(r.text ?? '', dists) : null
      await trace.emit('ai', pick ? 'ok' : 'warn', pick ? `The AI read the distributor as ${pick.name}` : 'The AI could not tell', { tokens: await trace.tokensSince(aiStart) })
      if (!pick) return out('needs_review', det.reason + ' The AI could not tell either.', { ruleId })
      distributorId = pick.id
      found = `; distributor ${pick.name} read by the AI`
    } else {
      await trace.emit('ai', 'skip', 'AI not allowed for this upload')
      return out('needs_review', det.reason, { ruleId })
    }
  }

  const isPdf = type === 'pdf'
  const steps = nextStep(rule.autonomy, isPdf)
  const note = `Picked up by the import agent from ${source.name} (${how || `rule “${rule.name}”`}${found}; period ${period.how}).` + (isPdf && !steps.length ? ' This is a PDF: use “Read PDF with AI” on this screen to turn it into rows you can review.' : '')
  await trace.emit('store', 'running')
  const stored = await storeStatement({
    admin, db: admin, orgId: org.id, distributorId, periodStart: period.start, periodEnd: period.end,
    kind: rule.kind, valueBasis: rule.value_basis as SsBasis, filename: item.filename, buf, contentType, uploadedBy: ctx.uploadedBy ?? null, note, maxBytes: MAX_FETCH_BYTES,
  })
  if (!stored.ok) {
    await trace.emit('store', stored.duplicate ? 'warn' : 'fail', stored.error)
    if (stored.duplicate) return out('duplicate', stored.error, { ruleId, fileId: stored.duplicate.id })
    return out(/over \d+ MB/.test(stored.error) ? 'needs_review' : 'failed', stored.error, { ruleId })
  }
  const fileId = stored.id
  await trace.emit('store', 'ok', 'Saved, not seen before', { period: period.start + ' to ' + period.end })
  const done = (status: ItemStatus, reason?: string, detail?: Record<string, unknown>) => out(status, reason, { fileId, ruleId, detail: { period: period!.start + ' to ' + period!.end, ...detail } })
  const load = async () => (await admin.from('statement_files').select('*').eq('id', fileId).single()).data as FileRow

  let status: ItemStatus = 'staged'
  let file = await load()
  let proved = !isPdf
  if (steps.includes('read')) {
    const readStart = new Date()
    await trace.emit('read', 'running', 'Reading the PDF')
    const r = await readPdfFile({ admin, db: admin, org, userId: null, file, ai: { allowed: rule.allow_ai && ctx.aiEnabled, denied: rule.allow_ai ? 'AI reading is not configured for this organisation.' : 'AI reading is not enabled for this rule.' } })
    if (!r.ok) {
      await trace.emit('read', 'fail', r.error)
      await admin.from('statement_files').update({ error: ('The last attempt to read this PDF did not work: ' + r.error).slice(0, 600) }).eq('id', fileId).eq('org_id', org.id)  // so the statement itself says why it has no rows
      return done('needs_review', r.error)
    }
    await trace.emit('read', 'ok', `Read ${r.rows} row(s), method ${r.method}`, { method: r.method, rows: r.rows, tokens: await trace.tokensSince(readStart) })
    status = 'read'
    proved = r.proved
    file = await load()
    if (!steps.includes('extract')) return done('read', 'PDF read. A person should check the rows and extract.', { method: r.method })
    if (!proved) return done('read', 'Read by AI. Rows are checked against the PDF text but quantities and amounts are not proved, so a person should check before extracting.', { method: r.method })
  }

  if (!steps.includes('read')) await trace.emit('read', 'skip', isPdf ? 'Staged only' : 'Not a PDF')
  if (steps.includes('extract')) {
    await trace.emit('extract', 'running')
    const dl = await admin.storage.from(BUCKET).download(file.storage_path)
    if (dl.error || !dl.data) return done('failed', 'Could not read the stored file.')
    let rows: unknown[][]
    try { rows = await readTable(Buffer.from(await dl.data.arrayBuffer()), file.filename) } catch (e) { return done('needs_review', (e as Error).message) }
    const str = rows.map(r => r.map(c => (c instanceof Date ? c.toISOString().slice(0, 10) : String(c ?? ''))))
    const dist = ctx.distributors.find(d => d.id === file.distributor_id)
    const m = buildMapping({ stock: file.kind === 'stock_sale', basis: file.value_basis as SsBasis, rows: str, statementMap: dist?.statement_map })
    if (m.missing.length) return done('needs_review', `Columns not recognised: ${m.missing.join(', ')}. Confirm the columns on the statement screen.`)
    // Extract first, review after: a product that is not in the list is left out (kept as D), never a reason to refuse the file.
    const attempt = { source: (source.type === 'webhook' ? 'webhook' : source.type === 'local' ? 'upload' : 'agent') as 'webhook' | 'upload' | 'agent', userId: ctx.uploadedBy ?? null, label: source.name }
    const args = { admin, db: admin, org, file, rows, headerIdx: m.headerIdx, map: m.map, ssMap: m.ssMap, order: m.order, skipUnknown: rule.autonomy === 'extract', attempt }
    const learn = rule.autonomy === 'extract' ? ('apply' as const) : ('suggest' as const)
    const dry = await extractFile({ ...args, dry: true, learnProducts: learn })
    if (dry.blocked) return done('needs_review', dry.blocked)
    if (!dry.ok) return done('needs_review', dry.message)
    if (dry.counts.skipped > 0 || dry.counts.repeated > 0) return done('needs_review', `Not extracted automatically: ${dry.counts.skipped} unreadable row(s) and ${dry.counts.repeated} repeated row(s) need a person’s check.`, { counts: dry.counts })
    if (dry.counts.lines === 0) return done('needs_review', 'Nothing new to extract: every line was already imported from an earlier file.', { counts: dry.counts })
    const real = await extractFile({ ...args, learnProducts: learn })
    if (real.inProgress) { await trace.emit('extract', 'warn', real.message); return done('staged', real.message, { attemptId: real.attemptId }) }
    if (!real.ok) { await trace.emit('extract', 'fail', real.message); return done('needs_review', real.message, { counts: real.counts, attemptId: real.attemptId }) }
    await trace.emit('extract', 'ok', `${real.counts.lines} line(s)`, { lines: real.counts.lines })
    await trace.emit('match', real.counts.exception ? 'warn' : 'ok', `${real.counts.matched} matched, ${real.counts.exception} exception(s), ${real.counts.floating} floating`, { matched: real.counts.matched, exception: real.counts.exception, floating: real.counts.floating })
    const lrn = real.learned?.length ? `Learned ${real.learned.length} product name(s): ${real.learned.slice(0, 6).join(', ')}${real.learned.length > 6 ? ', …' : ''}.` : ''
    return done('extracted', [lrn, real.counts.exception ? `${real.counts.exception} line(s) need review in Exceptions.` : '', real.counts.floating ? `${real.counts.floating} line(s) are floating sales (chemist not in master).` : '', real.leftOutProducts ? `${real.leftOutProducts} product(s) are not in your product list: their lines are kept as “Product not in list” and are not counted in any settlement. Add the products and extract again to include them.` : ''].filter(Boolean).join(' ') || undefined, { counts: real.counts, method: isPdf ? 'direct' : 'table', learned: real.learned ?? [] })
  }
  if (!steps.includes('extract')) await trace.emit('extract', 'skip', 'Staged for a person')
  return done(status)
}

// ---------------------------------------------------------------- context

async function loadCtx(admin: SupabaseClient, source: Source): Promise<Ctx> {
  const [{ data: org }, { data: rules }, { data: dists }, { count }] = await Promise.all([
    admin.from('organizations').select('id,reporting_currency').eq('id', source.org_id).single(),
    admin.from('agent_rules').select('*').eq('org_id', source.org_id).eq('source_id', source.id),
    admin.from('distributors').select('id,name,statement_map,aliases').eq('org_id', source.org_id),
    admin.from('ai_model_configs').select('id', { count: 'exact', head: true }).eq('org_id', source.org_id).eq('enabled', true),
  ])
  if (!org) throw new Error('Organisation not found.')
  return { admin, org: org as Ctx['org'], source, rules: (rules ?? []) as Rule[], distributors: (dists ?? []) as Dist[], aiEnabled: (count ?? 0) > 0 }
}

async function audit(admin: SupabaseClient, orgId: string, action: string, entity: string, id: string, details: Record<string, unknown>) {
  await admin.rpc('audit_write', { p_org: orgId, p_action: action, p_entity: entity, p_entity_id: id, p_details: details }).then(() => null, () => null)
}

async function secretOf(admin: SupabaseClient, source: Source): Promise<Secret> {
  const { data } = await admin.from('agent_source_secrets').select('secret_encrypted').eq('source_id', source.id).maybeSingle()
  if (!data?.secret_encrypted) return {}
  try { return JSON.parse(decryptSecret(data.secret_encrypted)) as Secret } catch { throw new Error('The stored credentials could not be decrypted. Enter them again.') }
}

// ---------------------------------------------------------------- a poll of one source

export type RunResult = { ok: boolean; message: string; runId?: string }

export async function runSource(admin: SupabaseClient, sourceId: string, trigger: 'schedule' | 'manual'): Promise<RunResult> {
  const started = Date.now()
  const { data: src } = await admin.from('agent_sources').select('*').eq('id', sourceId).maybeSingle()
  if (!src) return { ok: false, message: 'Source not found.' }
  const source = src as Source
  if (source.type === 'webhook') return { ok: false, message: 'An upload endpoint receives files; there is nothing to poll.' }

  await admin.from('agent_runs').update({ status: 'failed', error: 'The run did not finish (timed out).', finished_at: new Date().toISOString() })
    .eq('source_id', source.id).eq('status', 'running').lt('started_at', new Date(Date.now() - STALE_RUN_MS).toISOString())
  const { data: run, error: runErr } = await admin.from('agent_runs').insert({ org_id: source.org_id, source_id: source.id, trigger }).select('id').single()
  if (runErr || !run) return { ok: false, message: /agent_runs_one_running|duplicate/.test(runErr?.message ?? '') ? 'This source is already running. Try again in a minute.' : `Could not start the run: ${runErr?.message}` }
  // Push the next scheduled run out first so an overlapping scheduler tick cannot start it again.
  await admin.from('agent_sources').update({ next_run_at: nextRunAt(source.interval_minutes) }).eq('id', source.id)

  const counts = { found: 0, staged: 0, extracted: 0, needs_review: 0, duplicates: 0, skipped: 0, failed: 0 }
  let fatal: string | null = null
  let earlier = 0, earlierStatus = ''   // files seen before and left alone: reported in the message only, never written to agent_runs
  let conn: Awaited<ReturnType<typeof openConnector>> | null = null
  try {
    const ctx = await loadCtx(admin, source)
    conn = await openConnector(source.type, source.config, await secretOf(admin, source))
    const listed = await conn.list(source.max_files_per_run)
    counts.found = listed.length
    const known = new Map<string, { id: string; status: string; attempts: number; file: string | null; had: boolean }>()
    for (let i = 0; i < listed.length; i += 100) {
      const { data } = await admin.from('agent_items').select('id,external_id,status,attempts,statement_file_id,detail').eq('source_id', source.id).in('external_id', listed.slice(i, i + 100).map(l => l.externalId))
      for (const k of data ?? []) known.set(k.external_id, { id: k.id, status: k.status, attempts: k.attempts, file: k.statement_file_id ?? null, had: !!(k.detail as { file_id?: string } | null)?.file_id })
    }
    // An item handled before is skipped, UNLESS the statement it produced no longer exists (it was deleted): then it is fetched again.
    // Only an item that once had a statement counts: a file that never produced one (no rule, no period) must not be fetched and re-judged, or sent to the AI, on every run.
    const gone = (k: { status: string; file: string | null; had: boolean }) => !k.file && k.had && ['staged', 'read', 'extracted', 'needs_review', 'duplicate'].includes(k.status)
    const todo = listed.filter(l => { const k = known.get(l.externalId); return !k || k.status === 'new' || gone(k) || (k.status === 'failed' && k.attempts < MAX_ATTEMPTS) }).slice(0, source.max_files_per_run)
    earlier = listed.length - todo.length
    if (earlier) earlierStatus = listed.filter(l => !todo.includes(l)).map(l => known.get(l.externalId)?.status ?? '?').join(', ')

    // Moving handled originals (only where the source can): decided per file, and per email for attachments that arrive together.
    const fcfg = source.config as FileCfg
    const keyOf = (x: RemoteItem) => conn!.groupKey?.(x) ?? x.externalId
    const destOf = new Map<string, ReturnType<typeof moveDestination>>()
    for (const l of listed) { const k = known.get(l.externalId); if (k && !todo.includes(l)) destOf.set(l.externalId, moveDestination(k.status, !!k.file, fcfg)) }
    const movedGroups = new Set<string>()
    const moverFor = (it: RemoteItem): Mover => async o => {
      const dest = moveDestination(o.status, !!o.fileId, fcfg)
      destOf.set(it.externalId, dest)
      if (!dest || !conn?.move) return null
      const key = keyOf(it)
      if (movedGroups.has(key)) return null
      const sibs = listed.filter(x => keyOf(x) === key)
      if (sibs.some(x => destOf.get(x.externalId) !== dest)) return { state: 'ok', msg: 'Waiting for the other attachments of this email' }
      movedGroups.add(key)
      const month = monthOf(typeof o.detail?.period === 'string' ? o.detail.period.slice(0, 10) : null)
      const where = await conn.move(it, folderFor(fcfg, dest), { month, monthFolders: !!fcfg.month_folders })
      return { state: 'ok', msg: `Original moved to ${where}` }
    }

    for (const it of todo) {
      if (Date.now() - started > TIME_BUDGET_MS) break          // the rest stays unseen and is picked up by the next run
      const k = known.get(it.externalId)
      let itemId = k?.id
      if (itemId) await admin.from('agent_items').update({ run_id: run.id, attempts: (k?.attempts ?? 0) + 1, updated_at: new Date().toISOString() }).eq('id', itemId)
      else {
        const { data } = await admin.from('agent_items').insert({ org_id: source.org_id, source_id: source.id, run_id: run.id, external_id: it.externalId, filename: it.filename, size_bytes: it.size, sender: it.sender ?? null, subject: it.subject ?? null, received_at: it.receivedAt, attempts: 1 }).select('id').single()
        itemId = data?.id
      }
      if (!itemId) { counts.failed++; continue }   // could not record the file: say so instead of silently doing nothing
      let o: Outcome
      let sha: string | null = null
      const tr = makeTrace(admin, { orgId: source.org_id, sourceId: source.id, itemId })
      let fetched = false
      try {
        await tr.emit('receive', 'running', `Downloading ${it.filename}`)
        const f = await conn.fetch(it)
        fetched = true
        sha = createHash('sha256').update(f.buf).digest('hex')
        await tr.emit('receive', 'ok', `${Math.round(f.buf.length / 1024)} KB, sha256 ${sha.slice(0, 8)}`, { size: f.buf.length })
        o = await handleFile(ctx, it, f.buf, f.contentType, tr, moverFor(it))
      } catch (e) {
        const m = (e as Error).message
        o = /over \d+ MB/.test(m) ? out('needs_review', `The file is over ${Math.round(MAX_FETCH_BYTES / 1048576)} MB. Ask for it to be split by month.`) : out('failed', m.slice(0, 300))
        if (!fetched) { await tr.emit('receive', 'fail', o.reason); await tr.finish(o) }
      }
      await admin.from('agent_items').update({ status: o.status, reason: o.reason ?? null, statement_file_id: o.fileId ?? null, rule_id: o.ruleId ?? null, sha256: sha, detail: { ...(o.detail ?? {}), ...(o.fileId ? { file_id: o.fileId } : {}) }, updated_at: new Date().toISOString() }).eq('id', itemId)
      if (o.status === 'staged' || o.status === 'read') counts.staged++
      else if (o.status === 'extracted') counts.extracted++
      else if (o.status === 'needs_review') counts.needs_review++
      else if (o.status === 'duplicate') counts.duplicates++
      else if (o.status === 'skipped') counts.skipped++
      else counts.failed++
      if (['staged', 'read', 'extracted', 'duplicate'].includes(o.status)) await conn.done?.(it).catch(() => undefined)
    }
  } catch (e) {
    fatal = (e as Error).message.slice(0, 400)
  } finally {
    await conn?.close().catch(() => undefined)
  }

  const handled = counts.staged + counts.extracted + counts.needs_review + counts.duplicates + counts.skipped + counts.failed
  const status = fatal ? 'failed' : counts.failed && counts.failed === handled ? 'failed' : counts.failed || counts.needs_review ? 'partial' : 'ok'
  await admin.from('agent_runs').update({ status, finished_at: new Date().toISOString(), error: fatal, ...counts }).eq('id', run.id)
  await admin.from('agent_sources').update({ last_run_at: new Date().toISOString(), last_status: status, last_error: fatal }).eq('id', source.id)
  await audit(admin, source.org_id, 'agent.run', 'agent_source', source.id, { trigger, status, ...counts, error: fatal })
  return { ok: !fatal, runId: run.id, message: fatal ? `The run failed: ${fatal}` : `Found ${counts.found} file(s): ${counts.staged} staged, ${counts.extracted} extracted, ${counts.needs_review} need review, ${counts.duplicates} already had, ${counts.skipped} without a rule, ${counts.failed} failed.${earlier ? ` ${earlier} file(s) were already handled in an earlier run and were left alone (earlier status: ${earlierStatus}).` : ''}${counts.found === 0 && conn?.diag ? ' ' + conn.diag : ''}` }
}

/** Connects and lists a few files without importing anything: used by the "Test connection" button. */
export async function testSource(admin: SupabaseClient, sourceId: string): Promise<{ ok: boolean; message: string }> {
  const { data: src } = await admin.from('agent_sources').select('*').eq('id', sourceId).maybeSingle()
  if (!src) return { ok: false, message: 'Source not found.' }
  const source = src as Source
  if (source.type === 'webhook') return { ok: true, message: 'An upload endpoint has nothing to connect to. Send a test file to its address.' }
  let conn
  try {
    conn = await openConnector(source.type, source.config, await secretOf(admin, source))
    const l = await conn.list(5)
    return { ok: true, message: l.length ? `Connected. ${l.length} statement file(s) visible, for example: ${l.slice(0, 3).map(x => x.filename).join(', ')}.` : 'Connected, but no CSV, XLSX or PDF files were visible there.' }
  } catch (e) { return { ok: false, message: `Could not connect: ${(e as Error).message.slice(0, 250)}` } }
  finally { await conn?.close().catch(() => undefined) }
}

/** A file pushed to an upload endpoint. Handled at once; the same bytes sent twice are recognised and not imported again. */
export async function ingestUpload(admin: SupabaseClient, source: Source, f: { filename: string; buf: Buffer; contentType?: string; sender?: string | null; subject?: string | null }): Promise<Outcome> {
  const sha = createHash('sha256').update(f.buf).digest('hex')
  const item: RemoteItem = { externalId: `webhook:${sha}`, filename: f.filename, size: f.buf.length, receivedAt: new Date().toISOString(), sender: f.sender ?? null, subject: f.subject ?? null, folder: null }
  const { data: ins, error } = await admin.from('agent_items').insert({ org_id: source.org_id, source_id: source.id, external_id: item.externalId, filename: item.filename, size_bytes: item.size, sender: item.sender, subject: item.subject, received_at: item.receivedAt, sha256: sha, attempts: 1 }).select('id').single()
  if (error?.code === '23505') return out('duplicate', 'This exact file was already received.')
  if (error || !ins) return out('failed', 'Could not record the file. Send it again.')
  let o: Outcome
  const tr = makeTrace(admin, { orgId: source.org_id, sourceId: source.id, itemId: ins.id })
  await tr.emit('receive', 'ok', `${Math.round(f.buf.length / 1024)} KB received by upload, sha256 ${sha.slice(0, 8)}`, { size: f.buf.length })
  try { o = await handleFile(await loadCtx(admin, source), item, f.buf, f.contentType, tr) } catch (e) { o = out('failed', (e as Error).message.slice(0, 300)) }
  await admin.from('agent_items').update({ status: o.status, reason: o.reason ?? null, statement_file_id: o.fileId ?? null, rule_id: o.ruleId ?? null, detail: o.detail ?? {}, updated_at: new Date().toISOString() }).eq('id', ins.id)
  await admin.from('agent_sources').update({ last_run_at: new Date().toISOString(), last_status: o.status === 'failed' ? 'failed' : 'ok', last_error: o.status === 'failed' ? o.reason ?? null : null }).eq('id', source.id)
  await audit(admin, source.org_id, 'agent.upload', 'agent_source', source.id, { filename: f.filename, status: o.status })
  return o
}

/** The scheduler tick: runs every enabled source that is due, oldest first, within the time budget. */
export async function runDue(admin: SupabaseClient): Promise<{ ran: number; results: { source: string; message: string }[] }> {
  const started = Date.now()
  await Promise.resolve(admin.from('agent_item_events').delete().lt('created_at', new Date(Date.now() - 30 * 86_400_000).toISOString())).then(() => null, () => null)
  const { data } = await admin.from('agent_sources').select('id,name,org_id').eq('enabled', true).neq('type', 'webhook')
    .or(`next_run_at.is.null,next_run_at.lte.${new Date().toISOString()}`).order('next_run_at', { ascending: true, nullsFirst: true }).limit(10)
  const results: { source: string; message: string }[] = []
  // An organisation can switch the automatic check off. Its sources are then only run by a person, with Run now.
  const orgIds = [...new Set((data ?? []).map(s => s.org_id as string))]
  const { data: offOrgs } = orgIds.length ? await admin.from('organizations').select('id').in('id', orgIds).eq('agent_auto', false) : { data: [] as { id: string }[] }
  const off = new Set((offOrgs ?? []).map(o => o.id))
  for (const s of (data ?? []).filter(x => !off.has(x.org_id as string))) {
    if (Date.now() - started > TIME_BUDGET_MS) break
    const r = await runSource(admin, s.id, 'schedule')
    results.push({ source: s.name, message: r.message })
  }
  return { ran: results.length, results }
}

// ---------------------------------------------------------------- uploads made by people

/** The hidden source that carries uploads people make from their own computer. Created on first use; never polled and not shown in the sources list. */
export async function ensureLocalSource(admin: SupabaseClient, orgId: string): Promise<string> {
  const find = async () => (await admin.from('agent_sources').select('id').eq('org_id', orgId).eq('type', 'local').limit(1).maybeSingle()).data?.id as string | undefined
  const had = await find()
  if (had) return had
  const { data } = await admin.from('agent_sources').insert({ org_id: orgId, name: 'Uploads from people', type: 'local', config: {}, enabled: false }).select('id').single()
  const id = data?.id ?? (await find())
  if (!id) throw new Error('Could not prepare the upload channel.')
  return id
}

export type LocalChoice = { distributor_id: string | null; kind: 'invoice' | 'stock_sale'; value_basis: 'ptr' | 'nrv' | 'statement'; period_mode: Rule['period_mode']; autonomy: Rule['autonomy']; allow_ai: boolean }

/** A file a person picked on their own computer, handled by the agent with the choices on the screen (their defaults, as they confirmed or changed them). */
export async function ingestLocal(admin: SupabaseClient, orgId: string, userId: string, f: { filename: string; buf: Buffer; contentType?: string }, c: LocalChoice): Promise<Outcome & { itemId?: string; sourceId: string }> {
  const sourceId = await ensureLocalSource(admin, orgId)
  const sha = createHash('sha256').update(f.buf).digest('hex')
  const item: RemoteItem = { externalId: `local:${sha}:${randomUUID().slice(0, 8)}`, filename: f.filename, size: f.buf.length, receivedAt: new Date().toISOString(), sender: `user:${userId}`, subject: null, folder: null }
  const { data: ins, error } = await admin.from('agent_items').insert({ org_id: orgId, source_id: sourceId, external_id: item.externalId, filename: item.filename, size_bytes: item.size, sender: item.sender, received_at: item.receivedAt, sha256: sha, attempts: 1 }).select('id').single()
  if (error || !ins) return { ...out('failed', 'Could not record the upload. Try again.'), sourceId }
  const tr = makeTrace(admin, { orgId, sourceId, itemId: ins.id })
  await tr.emit('receive', 'ok', `${Math.round(f.buf.length / 1024)} KB from your computer, sha256 ${sha.slice(0, 8)}`, { size: f.buf.length })
  let o: Outcome
  try {
    const { data: src } = await admin.from('agent_sources').select('*').eq('id', sourceId).single()
    const base = await loadCtx(admin, src as Source)
    const rule: Rule = { id: '', name: 'Your choices', priority: 1, enabled: true, match_sender: null, match_subject: null, match_filename: null, match_folder: null, ...c }
    o = await handleFile({ ...base, rules: [rule], uploadedBy: userId }, item, f.buf, f.contentType, tr)
  } catch (e) { o = out('failed', (e as Error).message.slice(0, 300)) }
  await admin.from('agent_items').update({ status: o.status, reason: o.reason ?? null, statement_file_id: o.fileId ?? null, detail: { ...(o.detail ?? {}), ...(o.fileId ? { file_id: o.fileId } : {}) }, updated_at: new Date().toISOString() }).eq('id', ins.id)
  await audit(admin, orgId, 'agent.local_upload', 'agent_item', ins.id, { filename: f.filename, status: o.status })
  return { ...o, itemId: ins.id, sourceId }
}
