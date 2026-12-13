import { loadScopedAliases } from './mappings'
import { contentProblem } from './content'
import { chunk, mapPool, pageAllWaves } from '@/lib/parallel'
import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { friendly } from '@/lib/forms'
import { runAI } from '@/lib/ai/router'
import { pdfToText, pdfToGrid, pdfToRuns } from '@/lib/statements/pdf-read'
import { readByPages } from '@/lib/statements/pages'
import { runProfile, validateProfile } from '@/lib/statements/layout'
import { learnProfile } from '@/lib/statements/layout-ai'
import { chunkText, parseAiRows, rowsToCsv, SYSTEM_PROMPT, userPrompt, verifyRows } from '@/lib/statements/pdf'
import { rowFields } from '@/lib/statements/rowfields'
import { extractLines, parseNumber, type ColumnMap, type DateOrder, type RowDraft } from '@/lib/statements/parse'
import { buildIndex } from '@/lib/statements/match'
import { buildRows } from '@/lib/statements/build'
import { AVENUES_PROFILE } from '@/lib/statements/avenues'
import { cellRowsToCsv, cellRowsToStockCsv, isStockProfile, matchesProfile, runCellProfile, validateCellProfile, type Run } from '@/lib/statements/cells'
import { logRead } from '@/lib/statements/readlog'
import { findCachedRead, saveCachedRead } from '@/lib/statements/readcache'
import { modelFromNote } from '@/lib/statements/readstory'
import { salesTotals } from '@/lib/sales'
import { UNIFIED_PROMPT, printedGrandTotal, shapeOf, repairYears, unifiedToCsv, verifyUnified, type URow } from '@/lib/statements/unified'
import { looksLikeInvoiceRegister, looksLikeStockSale } from '@/lib/statements/invoice-detect'
import { suggestDraft, testDraft } from '@/lib/statements/layout-form'
import { looksLikeRsm, parseRsmGrid, parseRsmStockSale, rsmToCsv } from '@/lib/statements/rsm'
import { collectUnknown, proposeAll, aliasesFor, describe } from '@/lib/statements/product-learn'
import { buildProductIndex, SS_SYSTEM_PROMPT, extractStockSale, ssRowsToCsv, verifySsRows, type SsAiRow, type SsBasis, type SsMap } from '@/lib/statements/stocksale'
import { kindOf } from '@/lib/statements/read'
import { beginAttempt, failAttempt, stageAndPublish, type AttemptDb, type AttemptSource } from '@/lib/statements/attempt'

// The statement pipeline, shared by the screens (a signed-in person, row-level security on `db`) and by the import agent
// (no person, the service client on `db`). Callers decide WHO may do this; nothing here checks permissions.

export const BUCKET = 'statements'
export const MAX_BYTES = 4 * 1024 * 1024

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FileRow = Record<string, any>
export type Org = { id: string; reporting_currency: string }

export async function ensureBucket(admin: SupabaseClient) {
  const { error } = await admin.storage.createBucket(BUCKET, { public: false })
  if (error && !/already exists|duplicate/i.test(error.message)) throw new Error('Storage is not available: ' + error.message)
}

// ---------------------------------------------------------------- store

export type StoreResult =
  | { ok: true; id: string; pdf: boolean }
  | { ok: false; duplicate: { id?: string; filename: string; period_start: string; period_end: string } | null; error: string }

export async function storeStatement(o: {
  admin: SupabaseClient; db: SupabaseClient; orgId: string; distributorId: string; periodStart: string; periodEnd: string
  kind: 'invoice' | 'stock_sale'; valueBasis: SsBasis; filename: string; buf: Buffer; contentType?: string; uploadedBy: string | null; note?: string | null
  maxBytes?: number // browser uploads and the webhook stay at MAX_BYTES (Vercel's request limit); files the agent fetches itself may be larger
}): Promise<StoreResult> {
  const { admin, db, orgId, buf } = o
  const type = kindOf(o.filename)
  if (type === 'unsupported') return { ok: false, duplicate: null, error: 'Upload a CSV, XLSX or PDF file.' }
  if (buf.length === 0) return { ok: false, duplicate: null, error: 'The file is empty.' }
  const bad = contentProblem(o.filename, buf)
  if (bad) return { ok: false, duplicate: null, error: bad }
  const limit = o.maxBytes ?? MAX_BYTES
  if (buf.length > limit) return { ok: false, duplicate: null, error: `That file is over ${Math.round(limit / 1048576)} MB. Split it by month and upload the parts.` }
  if (o.periodEnd < o.periodStart) return { ok: false, duplicate: null, error: 'The period end cannot be before its start.' }
  const sha = createHash('sha256').update(buf).digest('hex')
  const { data: dup } = await db.from('statement_files').select('id,filename,period_start,period_end').eq('org_id', orgId).eq('sha256', sha).maybeSingle()
  if (dup) {
    await logRead(admin, { orgId, event: 'duplicate', file: { id: null, filename: o.filename, sha256: sha, distributor_id: o.distributorId, period_start: o.periodStart, period_end: o.periodEnd }, actorId: o.uploadedBy, details: { existing: dup.filename, existing_id: dup.id } })
    return { ok: false, duplicate: dup, error: `This exact file was already uploaded as ${dup.filename} (${dup.period_start} to ${dup.period_end}).` }
  }
  const safe = o.filename.replace(/[^\w.\-]+/g, '_').slice(0, 100)
  const storage_path = `${orgId}/${sha.slice(0, 16)}/${safe}`
  try { await ensureBucket(admin) } catch (e) { return { ok: false, duplicate: null, error: (e as Error).message } }
  const up = await admin.storage.from(BUCKET).upload(storage_path, buf, { contentType: o.contentType || 'application/octet-stream', upsert: false })
  if (up.error && !/exists/i.test(up.error.message)) return { ok: false, duplicate: null, error: 'Could not store the file: ' + up.error.message }
  const id = randomUUID()
  const { error } = await db.from('statement_files').insert({
    id, org_id: orgId, distributor_id: o.distributorId, filename: o.filename, storage_path, sha256: sha,
    period_start: o.periodStart, period_end: o.periodEnd, kind: o.kind, value_basis: o.kind === 'stock_sale' ? o.valueBasis : 'ptr',
    status: type === 'pdf' ? 'needs_review' : 'uploaded',
    error: o.note ?? (type === 'pdf' ? 'This is a PDF. Use “Read PDF with AI” on the next screen to turn it into rows you can review.' : null),
    ...(o.uploadedBy ? { uploaded_by: o.uploadedBy } : {}),
  })
  if (error) return { ok: false, duplicate: null, error: friendly(error.message) }
  await logRead(admin, { orgId, event: 'uploaded', file: { id, filename: o.filename, sha256: sha, distributor_id: o.distributorId, period_start: o.periodStart, period_end: o.periodEnd }, actorId: o.uploadedBy, details: { kind: o.kind, bytes: buf.length, type, source: o.uploadedBy ? 'person' : 'agent or webhook' } })
  return { ok: true, id, pdf: type === 'pdf' }
}

// ---------------------------------------------------------------- PDF → rows

export type ReadPdfResult = { ok: true; method: 'direct' | 'profile' | 'learned' | 'ai'; proved: boolean; rows: number; note: string; message: string } | { ok: false; error: string }

/** Turns a stored PDF into a CSV of rows to review. A known layout is read directly and proved; otherwise the AI reads it and every row is checked against the PDF text. */
export async function readPdfFile(o: ReadPdfArgs): Promise<ReadPdfResult> {
  const f = o.file as unknown as { id: string; filename: string; sha256: string; distributor_id: string; period_start: string; period_end: string }
  const lf = { id: f.id, filename: f.filename, sha256: f.sha256 ?? null, distributor_id: f.distributor_id ?? null, period_start: f.period_start ?? null, period_end: f.period_end ?? null }
  let r: ReadPdfResult
  try { r = await readPdfFileCore(o) }
  catch (e) { await logRead(o.admin, { orgId: o.org.id, event: 'read_failed', file: lf, actorId: o.userId, details: { error: (e as Error).message.slice(0, 500) } }); throw e }
  if (r.ok) await logRead(o.admin, { orgId: o.org.id, event: 'read', file: lf, actorId: o.userId, method: r.method, model: modelFromNote(r.note), details: { rows: r.rows, proved: r.proved, note: r.note.slice(0, 1500) } })
  else await logRead(o.admin, { orgId: o.org.id, event: 'read_failed', file: lf, actorId: o.userId, details: { error: r.error.slice(0, 900) } })
  return r
}

type ReadPdfArgs = {
  admin: SupabaseClient; db: SupabaseClient; org: Org; userId: string | null; file: FileRow
  ai: { allowed: boolean; denied?: string }
}

async function readPdfFileCore(o: ReadPdfArgs): Promise<ReadPdfResult> {
  const { admin, db, org, file } = o
  const deadline = Date.now() + 230_000  // the page may run 300 s; stop calling models well before that
  if (kindOf(file.filename) !== 'pdf') return { ok: false, error: 'This file is not a PDF.' }
  const dl = await admin.storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) return { ok: false, error: 'Could not read the stored file.' }
  let text = ''
  const buf = Buffer.from(await dl.data.arrayBuffer())
  try { text = await pdfToText(buf) } catch { return { ok: false, error: 'The PDF could not be opened. It may be damaged or password protected.' } }
  if (text.replace(/\s/g, '').length < 40) return { ok: false, error: 'This PDF has no readable text (it is probably a scan). Ask the distributor for an Excel / CSV file, or a text-based PDF.' }

  // The Companywise Customerwise stock-and-sale report is recognised from its own text, whatever type was chosen: the direct reader proves it in seconds, where the AI route can take minutes.
  if (file.kind !== 'stock_sale' && looksLikeRsm(text)) {
    const { error: ke } = await db.from('statement_files').update({ kind: 'stock_sale', value_basis: 'ptr' }).eq('id', file.id).eq('org_id', org.id)
    if (!ke) { file.kind = 'stock_sale'; file.value_basis = 'ptr' }
  }

  // The type chosen at upload may not fit: a report that lists invoices (Inv No / Date / Customer) is an invoice statement, whatever the form said. Read it as one.
  if (file.kind === 'stock_sale' && !looksLikeRsm(text) && looksLikeInvoiceRegister(text)) {
    const { error: ke } = await db.from('statement_files').update({ kind: 'invoice', value_basis: 'ptr' }).eq('id', file.id).eq('org_id', org.id)
    if (!ke) { file.kind = 'invoice'; file.value_basis = 'ptr' }
  }
  // And the other way round: a product-wise stock-and-sale report uploaded as invoices is read as stock and sale (the type is worked out from the file, not asked).
  if (file.kind === 'invoice' && !looksLikeInvoiceRegister(text) && looksLikeStockSale(text)) {
    const { error: ke } = await db.from('statement_files').update({ kind: 'stock_sale', value_basis: 'ptr' }).eq('id', file.id).eq('org_id', org.id)
    if (!ke) { file.kind = 'stock_sale'; file.value_basis = 'ptr' }
  }

  const store = async (csvBody: string, note: string) => {
    const csvName = `${file.filename}.extracted.csv`
    const csvPath = `${org.id}/${String(file.sha256).slice(0, 16)}/${csvName.replace(/[^A-Za-z0-9._-]+/g, '_')}`
    const up = await admin.storage.from(BUCKET).upload(csvPath, Buffer.from(csvBody, 'utf8'), { contentType: 'text/csv', upsert: true })
    if (up.error) return 'Could not store the converted rows: ' + up.error.message
    const { error } = await db.from('statement_files').update({ original_path: file.storage_path, storage_path: csvPath, filename: csvName, status: 'uploaded', error: note }).eq('id', file.id).eq('org_id', org.id)
    return error ? friendly(error.message) : null
  }

  // 1. A layout already learned for this organisation (read by code alone, proved against the report's own totals).
  let grid: string[] | null = null
  const getGrid = async () => (grid ??= await pdfToGrid(buf).catch(() => []))
  const stockSale = file.kind === 'stock_sale'
  if (stockSale) {
    const { data: saved } = await admin.from('statement_layouts').select('id, distributor_id, profile, times_used').eq('org_id', org.id).eq('status', 'active').eq('origin', 'manual').order('last_used_at', { ascending: false, nullsFirst: false }).limit(12)
    const list = [...(saved ?? [])].sort((a, b) => Number(b.distributor_id === file.distributor_id && !!file.distributor_id) - Number(a.distributor_id === file.distributor_id && !!file.distributor_id))
    for (const l of list) {
      const v = validateProfile(l.profile)
      if (!v.ok) continue
      const g = await getGrid()
      const r = g.length ? runProfile(g, v.profile) : null
      if (!r || !r.ok) continue
      const proofTxt = r.proof === 'source_text' ? 'no printed totals to prove it against' : `proved against the report's ${r.proof === 'both' ? 'subtotals and grand total' : r.proof === 'subtotals' ? 'subtotals' : 'grand total'}`
      const note = `Read by code with the saved layout "${v.profile.name}" (no AI): ${r.rows.length} product line(s) for ${r.chemists} chemist(s), total ${r.total.toFixed(2)}, ${proofTxt}. Compare the preview with the PDF before extracting.`
      const bad = await store(rsmToCsv(r.rows), note)
      if (bad) return { ok: false, error: bad }
      await admin.from('statement_layouts').update({ times_used: (l.times_used ?? 0) + 1, last_used_at: new Date().toISOString(), last_proof: r.proof }).eq('org_id', org.id).eq('id', l.id)
      return { ok: true, method: 'profile', proved: !r.unproven, rows: r.rows.length, note, message: `PDF read with a saved layout: ${r.rows.length} lines, total ${r.total.toFixed(2)}. Check the rows below, then extract.` }
    }
  }

  // Cell layouts: a report whose text sits in fixed columns is read by position and proved against its own subtotals and Grand Total. The distributor's saved layouts come first, then the built-in Avenues one.
  let avWhy = ''
  {
    const { data: saved } = await admin.from('statement_layouts').select('id, distributor_id, profile, times_used').eq('org_id', org.id).eq('status', 'active').eq('origin', 'manual').eq('profile->>type', 'cells').order('last_used_at', { ascending: false, nullsFirst: false }).limit(20)
    const mine = (l: { distributor_id: string | null }) => Number(l.distributor_id === file.distributor_id && !!file.distributor_id)
    const candidates = [...(saved ?? [])].sort((x, y) => mine(y) - mine(x)).map(l => ({ id: l.id as string | null, times: (l.times_used ?? 0) as number, v: validateCellProfile(l.profile) }))
      .flatMap(c => (c.v.ok ? [{ id: c.id, times: c.times, profile: c.v.profile }] : []))
    candidates.push({ id: null, times: 0, profile: AVENUES_PROFILE })
    let runs: Run[][] | null = null
    for (const c of candidates) {
      if (!matchesProfile(text, c.profile)) continue
      const stockLayout = isStockProfile(c.profile)
      const want = stockLayout ? 'stock_sale' : 'invoice'
      if (file.kind !== want) {  // the layout says what kind of report this is, whatever type was chosen
        const { error: ke } = await db.from('statement_files').update({ kind: want, value_basis: 'ptr' }).eq('id', file.id).eq('org_id', org.id)
        if (!ke) { file.kind = want; file.value_basis = 'ptr' }
      }
      runs ??= await pdfToRuns(buf).catch(() => [])
      const r = runCellProfile(runs, c.profile)
      if (!r.ok) { avWhy = avWhy || `${c.profile.name}: ${r.reason}`; continue }
      const withTax = r.totals.amount !== undefined && r.totals.amount !== r.totals.value ? ` (${r.totals.amount.toFixed(2)} with tax)` : ''
      const note = `Read directly from the PDF with the layout "${c.profile.name}" (no AI): ${r.rows.length} ${stockLayout ? 'product' : 'invoice'} line(s) for ${r.chemists} chemist(s), value ${r.total.toFixed(2)}${withTax}, which matches the totals printed on the report. Compare the preview with the PDF before extracting.`
      const bad = await store(stockLayout ? cellRowsToStockCsv(r.rows) : cellRowsToCsv(r.rows, c.profile.valueField ?? 'value'), note)
      if (bad) return { ok: false, error: bad }
      if (c.id) await admin.from('statement_layouts').update({ times_used: c.times + 1, last_used_at: new Date().toISOString(), last_proof: 'both' }).eq('org_id', org.id).eq('id', c.id)
      return { ok: true, method: c.id ? 'profile' : 'direct', proved: true, rows: r.rows.length, note, message: `PDF read: ${r.rows.length} lines, value ${r.total.toFixed(2)} (matches the report). Check the rows below, then extract.` }
    }
  }

  // An invoice report with a clear column-title row and a printed total: suggest the column layout from the PDF itself and use it only if it adds up to that total.
  let autoWhy = ''
  if (file.kind === 'invoice' || !looksLikeRsm(text)) {
    const runs = await pdfToRuns(buf).catch(() => [] as Run[][])
    const sd = runs.length ? suggestDraft(runs) : null
    if (sd?.proved) {
      const t = testDraft(runs, sd.draft, text)
      if (t.ok) {
        const r = t.result
        const stockAuto = isStockProfile(t.profile)
        const note = `Read directly from the PDF with an automatic column layout (no AI): ${r.rows.length} ${stockAuto ? 'product' : 'invoice'} line(s) for ${r.chemists || 'the'} chemist(s), value ${r.total.toFixed(2)}, which matches the total printed on the report. The layout is not saved: use “Set up the column layout” to keep it for this distributor. Compare the preview with the PDF before extracting.`
        const wantAuto = stockAuto ? 'stock_sale' : 'invoice'
        if (file.kind !== wantAuto) {
          const { error: ke } = await db.from('statement_files').update({ kind: wantAuto, value_basis: 'ptr' }).eq('id', file.id).eq('org_id', org.id)
          if (!ke) { file.kind = wantAuto; file.value_basis = 'ptr' }
        }
        const bad = await store(stockAuto ? cellRowsToStockCsv(r.rows) : cellRowsToCsv(r.rows, t.profile.valueField ?? 'value'), note)
        if (bad) return { ok: false, error: bad }
        return { ok: true, method: 'direct', proved: true, rows: r.rows.length, note, message: `PDF read: ${r.rows.length} lines, value ${r.total.toFixed(2)} (matches the report). Check the rows below, then extract.` }
      }
      autoWhy = t.reason
    } else if (sd) autoWhy = 'the columns were found but the lines could not be added up to a printed total'
  }

  let rsmWhy = ''
  if (file.kind === 'stock_sale' && looksLikeRsm(text)) {
    let r = parseRsmStockSale(text)
    if (!r.ok) { const g = await getGrid(); if (g.length) { const r2 = parseRsmGrid(g); if (r2.ok) r = r2 } }  // the layout with a "Sch Disc" column needs the cell rows
    if (r.ok) {
      const note = `Read directly from the PDF (no AI): ${r.rows.length} product line(s) for ${r.chemists} chemist(s), total ${r.total.toFixed(2)}, which matches the total printed on the report. Compare the preview with the PDF before extracting.`
      const bad = await store(rsmToCsv(r.rows), note)
      if (bad) return { ok: false, error: bad }
      return { ok: true, method: 'direct', proved: true, rows: r.rows.length, note, message: `PDF read: ${r.rows.length} lines, total ${r.total.toFixed(2)} (matches the report). Check the rows below, then extract.` }
    }
    rsmWhy = r.reason
  }
  // The same file (fingerprint, distributor and period) was already read by the AI: use those rows, so the same PDF always gives the same rows.
  const cacheKey = { orgId: org.id, sha256: file.sha256 ?? null, distributorId: file.distributor_id ?? null, periodStart: file.period_start ? String(file.period_start) : null, periodEnd: file.period_end ? String(file.period_end) : null }
  const cached = await findCachedRead(admin, cacheKey)
  if (cached) {
    if (cached.kind !== file.kind) {
      const { error: ke } = await db.from('statement_files').update({ kind: cached.kind, value_basis: cached.value_basis ?? file.value_basis ?? 'ptr' }).eq('id', file.id).eq('org_id', org.id)
      if (!ke) { file.kind = cached.kind as typeof file.kind; file.value_basis = (cached.value_basis ?? file.value_basis ?? 'ptr') as typeof file.value_basis }
    }
    const note = `Reused the earlier AI read of this exact file (read ${String(cached.created_at).slice(0, 10)}), so the rows are the same as before. ${cached.note}`.slice(0, 4000)
    const bad = await store(cached.csv, note)
    if (bad) return { ok: false, error: bad }
    return { ok: true, method: 'ai', proved: false, rows: cached.rows, note, message: 'PDF read (the same file was read before, so the same rows are used). Check the rows below against the original, then extract.' }
  }

  if (!o.ai.allowed) {
    return { ok: false, error: (rsmWhy || avWhy) ? `The report layout was recognised but did not add up (${rsmWhy || avWhy}), and the AI reader is not available. ${o.ai.denied ?? ''}`.trim() : (o.ai.denied ?? 'The AI reader is not available.') }
  }

  // 3. A layout nobody has taught us yet: the AI describes it from a small masked sample, code reads the whole file and must prove it.
  let learnWhy = ''
  const learnBy = Date.now() + 110_000  // layout learning may use at most ~2 minutes in total, however many attempts it makes
  if (stockSale && LEARN_LAYOUTS_WITH_AI) {
    const g = await getGrid()
    if (g.length) {
      const learned = await learnProfile({ rows: g, ask: async messages => { const r = await runAI({ orgId: org.id, userId: o.userId, purpose: 'statement_layout', light: false, messages, deadline: learnBy, minOutputTokens: 4000, context: { fileId: file.id, note: 'layout learning' } }); return r.ok ? (r.text ?? null) : null } })
      if (learned.ok && !learned.result.unproven) {
        const r = learned.result
        const note = `New layout learned by AI from a sample (${learned.attempts} attempt(s)) and then read by code: ${r.rows.length} product line(s) for ${r.chemists} chemist(s), total ${r.total.toFixed(2)}, proved against the report's printed totals. The layout is saved for next time. Compare the preview with the PDF before extracting.`
        const bad = await store(rsmToCsv(r.rows), note)
        if (bad) return { ok: false, error: bad }
        await admin.from('statement_layouts').insert({ org_id: org.id, distributor_id: file.distributor_id ?? null, name: learned.profile.name.slice(0, 80), profile: learned.profile, origin: 'ai', times_used: 1, last_used_at: new Date().toISOString(), last_proof: r.proof })
        return { ok: true, method: 'learned', proved: true, rows: r.rows.length, note, message: `PDF read: new layout learned and proved. ${r.rows.length} lines, total ${r.total.toFixed(2)}. Check the rows below, then extract.` }
      }
      learnWhy = learned.ok ? 'the layout read the file but the totals could not be checked' : learned.reason
    }
  }

  // 4. The AI reads the statement whatever its type: the same fields every time, each row checked against the PDF text, then the rows are put in the form the pipeline needs.
  // Some PDFs print narrow columns so close together that the plain text glues them ("389.85" + free 0 + qty 3 becomes "389.8503"). The AI cannot read that
  // reliably and the row check cannot find the figures. The column-aware text keeps them apart, so it is what the AI reads in that case, and it also backs the check.
  const gridText = (await getGrid()).join('\n')
  const glued = gridText.length > 0 && (text.match(/\b\d+\.\d{4,5}\b/g) ?? []).length >= 5
  const aiText = glued ? gridText : text
  const proofText = gridText ? `${text}\n${gridText}` : text
  // First choice: a model that looks at the page images (it sees the columns as printed). Every figure it gives is then proved against the PDF text, and rows that
  // cannot be proved are sent back to the pages once. If no such model can be used, or it fails, the text reader below takes over.
  const pages = await readByPages({ buf, proofText, orgId: org.id, userId: o.userId, fileId: file.id, deadline }).catch((e: Error) => ({ ok: false as const, why: e.message.slice(0, 160) }))
  let proposed: URow[] = [], truncated = false, pagesNote = '', failed = 0
  if (pages.ok) {
    proposed = pages.rows
    const c = pages.check
    pagesNote = `Read from the page images (${pages.model}) and checked line by line against the PDF text: ${pages.rows.length} row(s).${c.doubted ? ` ${c.doubted} row(s) were looked at again on the pages${c.fixed ? `, ${c.fixed} corrected` : ''}.` : ''}${c.unproven.length ? ` ${c.unproven.length} row(s) still have a quantity, free quantity or rate that could not be confirmed, so those figures were left empty.` : ''}${c.rejected.length ? ` ${c.rejected.length} row(s) were left out because they could not be found in the PDF.` : ''}`
  } else {
    const ch = chunkText(aiText); truncated = ch.truncated
    const chunks = ch.chunks
    const results = await mapPool(chunks, 3, (c, i) => runAI({
      orgId: org.id, userId: o.userId, purpose: 'statement_pdf', light: true, deadline, minOutputTokens: 8000, context: { fileId: file.id, note: `part ${i + 1} of ${chunks.length}` },
      messages: [{ role: 'system', content: UNIFIED_PROMPT }, { role: 'user', content: userPrompt(c) }],
    }))
    failed = results.filter(r => !r.ok).length
    if (failed === results.length) {
      const why = results[0]?.trail.map(t => `${t.label}: ${t.outcome}${t.detail ? ' (' + t.detail + ')' : ''}`).join('; ') || 'no model configured'
      return { ok: false, error: `No AI model could read the PDF. Page reader: ${pages.why}. Text reader: ${why}`.slice(0, 900) }
    }
    proposed = results.flatMap(r => (r.ok ? (parseAiRows(r.text ?? '') as unknown as URow[]) : []))
    pagesNote = `The page images were not used (${pages.why}), so the text was read instead.`
  }
  const { ok: ok0, rejected, unproven } = verifyUnified(proposed, proofText)
  const yearFix = repairYears(ok0, String(file.period_start ?? ''), String(file.period_end ?? ''))
  const ok = yearFix.rows
  if (!ok.length) return { ok: false, error: 'The AI did not find any rows that match the PDF text. Try an Excel / CSV version.' + (proposed.length ? ` (The AI proposed ${proposed.length} row(s); ${rejected.length} were rejected, for example: ${rejected.slice(0, 2).map(x => x.why).join('; ') || 'none'}.)` : ' (The AI returned no rows.)') + (autoWhy ? ` (Automatic column layout: ${autoWhy}.)` : '') + (avWhy ? ` (The report layout was recognised but could not be proved: ${avWhy}.)` : '') }
  const shape = shapeOf(ok)
  const conv = unifiedToCsv(ok, shape, { periodEnd: String(file.period_end ?? ''), key: String(file.sha256 ?? '').slice(0, 6).toUpperCase() || 'ST' })
  if (conv.kind !== file.kind) {
    const { error: ke } = await db.from('statement_files').update({ kind: conv.kind, value_basis: conv.kind === 'invoice' ? 'ptr' : (file.value_basis ?? 'ptr') }).eq('id', file.id).eq('org_id', org.id)
    if (!ke) { file.kind = conv.kind; if (conv.kind === 'invoice') file.value_basis = 'ptr' }
  }
  const printed = printedGrandTotal(text), got = ok.reduce((t, r) => t + (parseNumber(r.amount as string | number) ?? 0), 0)
  const totalNote = printed !== null && (shape !== 'product' || ok.every(r => parseNumber(r.amount as string | number) !== null)) && Math.abs(Math.abs(got) - printed) > 1 ? `The rows add up to ${got.toFixed(2)} but the statement prints a total of ${printed.toFixed(2)}, so rows may be missing or wrong.` : printed !== null && (shape !== 'product' || ok.every(r => parseNumber(r.amount as string | number) !== null)) ? `The rows add up to ${got.toFixed(2)} and the statement prints a total of ${printed.toFixed(2)}: they match.` : ''
  const note = [
    `Read from the PDF with AI as ${shape === 'invoice' ? 'invoice lines' : shape === 'product' ? 'product lines per chemist' : 'chemist amounts'}: ${ok.length} row(s) kept.`,
    yearFix.fixed ? `${yearFix.fixed} row(s) had a misread year in the date and it was corrected to the statement's year.` : '',
    rejected.length ? `${rejected.length} row(s) dropped because they did not match the PDF text.` : '',
    pagesNote,
    unproven.length ? `${unproven.length} row(s) had a quantity, free quantity or rate that is not printed on that row's line in the PDF, so those figures were left empty. Check them against the PDF.` : '',
    totalNote,
    conv.madeRefs ? `The statement prints no invoice number on ${conv.madeRefs} line(s), so a reference was made for each.` : '',
    conv.datedByMonth ? `${conv.datedByMonth} line(s) carry no date, so the statement's last day was used.` : '',
    failed ? `${failed} part(s) of the PDF could not be read.` : '',
    truncated ? 'The PDF is long: only the first part was read.' : '',
    learnWhy ? `A layout could not be proved (${learnWhy}), so rows were read in parts by AI and are not proved.` : '',
    rsmWhy ? `The report layout was recognised but did not add up (${rsmWhy}), so the AI reader was used instead.` : '',
    'Compare the preview with the PDF before extracting.',
  ].filter(Boolean).join(' ')
  const bad = await store(conv.csv, note)
  if (bad) return { ok: false, error: bad }
  if (!failed && !truncated) await saveCachedRead(admin, cacheKey, { kind: conv.kind, value_basis: conv.kind === 'invoice' ? 'ptr' : (file.value_basis ?? 'ptr'), csv: conv.csv, note, rows: ok.length })
  return { ok: true, method: 'ai', proved: false, rows: ok.length, note, message: 'PDF read. Check the rows below against the original, then extract.' }
}

// ---------------------------------------------------------------- extract

export type ExtractResult = {
  ok: boolean; message: string
  /** Product names the app tied to the product list on its own (confident matches only), as "printed → Nemus code". */
  learned?: string[]
  /** Products left out because they are not in the product list (kept as category D), counted by product. */
  leftOutProducts?: number
  /** Set when nothing was saved because something must be fixed first (unknown product, no price, no usable rows…). */
  blocked?: string
  /** Another attempt is already processing this file (its id is in attemptId); nothing new was started. */
  inProgress?: boolean
  /** The file already has its result (published by attemptId); nothing was processed again. */
  already?: boolean
  /** The attempt this call belongs to (see statement_attempts). */
  attemptId?: string
  counts: { lines: number; matched: number; exception: number; floating: number; skipped: number; repeated: number; alreadyImported: number; readNote?: string }
  dry: boolean
}
/** Layouts described by an AI from a sample are no longer learned or used: they gave a different result from the page reader on the same PDF. Statements are read from their pages by a paid model, checked against the PDF text. Layouts a person set up by hand are still used. */
const LEARN_LAYOUTS_WITH_AI = false
const none = { lines: 0, matched: 0, exception: 0, floating: 0, skipped: 0, repeated: 0, alreadyImported: 0 }

export type ExtractArgs = {
  admin: SupabaseClient; db: SupabaseClient; org: Org; file: FileRow; rows: unknown[][]; headerIdx: number
  map: ColumnMap; ssMap: SsMap; order: DateOrder; dry?: boolean
  /** 'apply': names that clearly belong to a product (name and price agree) are tied to it automatically. 'suggest' (default): only suggested to a person. */
  learnProducts?: 'apply' | 'suggest'
  /** Leave out the rows of products that are not in the product list (and say so), instead of refusing the whole file. */
  skipUnknown?: boolean
  /** Who or what is doing this, for the attempt history. Defaults to a person on the statement screen. */
  attempt?: { source: AttemptSource; userId: string | null; label: string | null }
}

/**
 * Reads the rows of a stored statement into statement_lines (and review items). With `dry` nothing is written: the same counts are returned so a caller can decide whether it is clean.
 * A real run is an ATTEMPT: the rows are staged and then published in one database transaction, so people never see a partial result, a failure leaves any earlier result alone,
 * a product name learned on the way is kept only if the import succeeds, and two runs at once give one result. The stored file is reused for a retry.
 */
export async function extractFile(o: ExtractArgs): Promise<ExtractResult> {
  if (o.dry) return extractCore(o, null)
  const adb = o.admin as unknown as AttemptDb
  const info = o.attempt ?? { source: 'manual' as const, userId: null, label: null }
  const params = { map: o.map, ssMap: o.ssMap, order: o.order, headerIdx: o.headerIdx, skipUnknown: !!o.skipUnknown, learnProducts: o.learnProducts ?? 'suggest' }
  let b: Awaited<ReturnType<typeof beginAttempt>>
  try { b = await beginAttempt(adb, { orgId: o.org.id, fileId: o.file.id, source: info.source, userId: info.userId, label: info.label, params }) }
  catch (e) { return { ok: false, message: 'Could not start the import: ' + friendly((e as Error).message), counts: none, dry: false } }
  if (b.state === 'already_running') {
    return { ok: false, inProgress: true, attemptId: b.id, message: 'This file is already being processed' + (b.startedAt ? ` (started ${new Date(b.startedAt).toISOString().slice(11, 16)} UTC)` : '') + '. Open the statement to see the outcome; nothing was started twice.', counts: none, dry: false }
  }
  if (b.state === 'already_done') {
    return { ok: false, already: true, attemptId: b.id ?? undefined, message: 'This file was already processed. The existing result is on the statement screen; nothing was imported twice.', counts: none, dry: false }
  }
  let r: ExtractResult
  try { r = await extractCore(o, b.id) }
  catch (e) {
    const m = 'Import failed and nothing was saved: ' + friendly((e as Error).message) + ' You can retry; the stored file is reused.'
    await failAttempt(adb, b.id, m)
    await logExtract(o, info.userId, { ok: false, message: m } as ExtractResult)
    return { ok: false, message: m, counts: none, dry: false, attemptId: b.id }
  }
  if (!r.ok) await failAttempt(adb, b.id, r.message)
  await logExtract(o, info.userId, r)
  return { ...r, attemptId: b.id }
}

/** The permanent read log: what this extraction produced, including the lines and value in each of A to D, so two uploads of one file can be compared later. */
async function logExtract(o: ExtractArgs, userId: string | null, r: ExtractResult): Promise<void> {
  const f = o.file as unknown as { id: string; filename: string; sha256: string; distributor_id: string; period_start: string; period_end: string }
  const lf = { id: f.id, filename: f.filename, sha256: f.sha256 ?? null, distributor_id: f.distributor_id ?? null, period_start: f.period_start ?? null, period_end: f.period_end ?? null }
  if (!r.ok) { await logRead(o.admin, { orgId: o.org.id, event: 'extract_failed', file: lf, actorId: userId, details: { error: r.message.slice(0, 900) } }); return }
  let categories: unknown = null
  try { categories = await salesTotals(o.admin as never, { org: o.org.id, file: f.id }) } catch { /* the story is still useful without it */ }
  const c = r.counts
  await logRead(o.admin, { orgId: o.org.id, event: 'extracted', file: lf, actorId: userId, details: { ...c, categories, currency: o.org.reporting_currency, attempt: r.attemptId ?? null } })
}

async function extractCore(o: ExtractArgs, attemptId: string | null): Promise<ExtractResult> {
  const { admin, org, file, rows, headerIdx, map, ssMap, order } = o
  const dry = !!o.dry
  const stock = file.kind === 'stock_sale'
  const learned: string[] = []
  const aliasWrites: { product_id: string; add: string[] }[] = []   // applied together with the rows, never earlier
  let leftOut: string[] = []
  let leftLines: ReturnType<typeof extractStockSale>['leftOut'] = []
  let ex: { lines: ReturnType<typeof extractLines>['lines'] | ReturnType<typeof extractStockSale>['lines']; issues: { row: number; reason: string }[]; duplicates: { row: number; key: string; same: boolean }[]; rowLog: RowDraft[] }
  if (stock) {
    // Values come from the product master (or, for the "statement" basis, from the distributor's printed value). If any product or price is missing, nothing is saved, so no business is silently left out.
    const [{ data: prods }, { data: prs }] = await Promise.all([
      admin.from('products').select('id,code,name,pack,aliases').eq('org_id', org.id),
      admin.from('product_prices').select('product_id,valid_from,nrv,ptr').eq('org_id', org.id),
    ])
    const priceRows = (prs ?? []).map(p => ({ product_id: p.product_id, valid_from: p.valid_from, nrv: Number(p.nrv), ptr: Number(p.ptr) }))
    let products = (prods ?? []).map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack, aliases: p.aliases ?? [] }))
    const basisV = (['nrv', 'statement'].includes(file.value_basis) ? file.value_basis : 'ptr') as SsBasis
    const run = () => extractStockSale({ rows, headerIdx, map: ssMap, distributorId: file.distributor_id, periodStart: file.period_start, periodEnd: file.period_end, products, prices: priceRows, basis: basisV })
    let r = run()
    let suggestions: string[] = []
    if (r.problem.unknown.length) {
      // Distributors print their own item codes and short names. Tie them to our products by name AND unit price; apply only the clear-cut ones.
      const pidx = buildProductIndex(products)
      const unknownItems = collectUnknown({ rows, headerIdx, map: ssMap, known: (_code, name, pack) => !!pidx.find(name, pack || null) })
      const proposals = proposeAll(unknownItems, products, priceRows, file.period_end)
      if (o.learnProducts === 'apply') {
        for (const pr of proposals.filter(x => x.confidence === 'confident')) {
          const add = aliasesFor(pr, products)
          if (!add.length || !pr.product) continue
          const target = products.find(p => p.id === pr.product!.id)!
          if (!dry) aliasWrites.push({ product_id: target.id, add })
          target.aliases = [...target.aliases, ...add]
          learned.push(`${pr.item.name} → ${pr.product.name}`)
        }
        if (learned.length) { products = [...products]; r = run() }
      }
      const left = new Set(r.problem.unknown)
      suggestions = proposals.filter(x => left.has(x.item.name)).slice(0, 8).map(describe)
    }
    if ((r.problem.unknown.length && !o.skipUnknown) || r.problem.noPrice.length) {
      const parts = [
        r.problem.unknown.length ? `${r.problem.unknown.length} product(s) are not in the product list: ${r.problem.unknown.slice(0, 12).join(', ')}${r.problem.unknown.length > 12 ? ', …' : ''}.` : '',
        suggestions.length ? `Suggested matches (please confirm, then add as an alias of the product): ${suggestions.join('; ')}.` : '',
        r.problem.noPrice.length ? `No price is in force on ${file.period_end} for: ${r.problem.noPrice.slice(0, 12).join(', ')}.` : '',
      ].filter(Boolean).join(' ')
      const m = `Nothing was imported. ${parts} Add or import them under Products, then extract again. Or tick “Leave out products that are not in my product list” and extract again.`
      return { ok: false, message: m, blocked: m, counts: none, dry, learned }
    }
    ex = { lines: r.lines, issues: r.issues, duplicates: [], rowLog: r.rowLog }
    if (o.skipUnknown) leftLines = r.leftOut
    if (o.skipUnknown && r.problem.unknown.length) leftOut = r.problem.unknown.map(k => `${k} (${r.problem.unknownDetail[k]?.rows ?? 0} row${(r.problem.unknownDetail[k]?.rows ?? 0) === 1 ? '' : 's'}, value ${Math.round((r.problem.unknownDetail[k]?.value ?? 0) * 100) / 100})`)
  } else {
    ex = extractLines({ rows, headerIdx, map, dateOrder: order, distributorId: file.distributor_id, periodStart: file.period_start, periodEnd: file.period_end })
  }

  // Lines already imported from another file (overlapping periods) are duplicates, never counted twice.
  const keys = [...ex.lines, ...leftLines].map(l => l.dedupe_key)
  const existing = new Set<string>()
  const existingFile = new Map<string, string>()
  await mapPool(chunk(keys, 100), 6, async part => {
    const { data } = await admin.from('statement_lines').select('dedupe_key,file_id').eq('org_id', org.id).in('dedupe_key', part)
    for (const r of data ?? []) { existing.add(r.dedupe_key); existingFile.set(r.dedupe_key, r.file_id) }
  })
  const fresh = ex.lines.filter(l => !existing.has(l.dedupe_key))
  const freshLeft = leftLines.filter(l => !existing.has(l.dedupe_key))
  const crossDup = ex.lines.length - fresh.length

  // Hosted Supabase returns at most 1000 rows per request, so master lists are read page by page.
  const pages = pageAllWaves
  const [phs, als0, { data: rule }, dcs, scoped] = await Promise.all([
    pages((a, b) => admin.from('pharmacies').select('id,registered_name,trading_name,tax_id,active,address').eq('org_id', org.id).order('id').range(a, b)),
    pages((a, b) => admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id).order('id').range(a, b)),
    admin.from('rule_versions').select('match_threshold').eq('org_id', org.id).eq('status', 'active').maybeSingle(),
    pages((a, b) => admin.from('pharmacy_distributors').select('distributor_id,pharmacy_id,distributor_code').eq('org_id', org.id).eq('distributor_id', file.distributor_id).not('distributor_code', 'is', null).order('pharmacy_id').range(a, b)),
    loadScopedAliases(admin, org.id, file.distributor_id),
  ])
  const als = [...als0, ...scoped]   // names confirmed for this distributor count only here
  const idx = buildIndex(phs, als, dcs)
  const threshold = Number(rule?.match_threshold ?? 85)
  const { lineRows, exceptions, counts } = buildRows({ lines: fresh, idx, threshold, orgId: org.id, currency: org.reporting_currency, file: file as { id: string; distributor_id: string }, newId: randomUUID })
  // Rows of products that are not in the list: kept for reporting as category D (never counted in a settlement). The chemist is matched when it can be, but no exception is raised for it.
  const left = buildRows({ lines: freshLeft, idx, threshold, orgId: org.id, currency: org.reporting_currency, file: file as { id: string; distributor_id: string }, newId: randomUUID })
  for (const r of left.lineRows) { r.match_status = 'no_product'; lineRows.push(r) }
  const skipped = ex.issues.length
  const tally = { lines: lineRows.length, matched: counts.matched, exception: counts.exception, floating: counts.floating, skipped, repeated: ex.duplicates.length, alreadyImported: crossDup,
    // How the PDF was read and whether its total was proved: kept with the attempt, because the note is replaced when the rows are saved.
    ...((file as { original_path?: string | null; error?: string | null }).original_path && (file as { error?: string | null }).error ? { readNote: String((file as { error?: string | null }).error).slice(0, 900) } : {}) }
  if (dry) return { ok: true, message: `Would extract ${lineRows.length} line(s): ${counts.matched} matched, ${counts.exception} to review, ${counts.floating} floating.`, counts: tally, dry, learned }

  for (const d of ex.duplicates.slice(0, 100)) exceptions.push({ org_id: org.id, kind: d.same ? 'duplicate' : 'conflict', detail: `Row ${d.row} of ${file.filename} repeats ${d.key.split('|').slice(1).join(' / ')}${d.same ? '' : ' with a different value'}` })
  if (crossDup) exceptions.push({ org_id: org.id, kind: 'duplicate', detail: `${crossDup} line(s) in ${file.filename} were already imported from an earlier file and were not counted again` })

  const sourceRows = await buildSourceRows({ admin, orgId: org.id, fileId: file.id, currency: org.reporting_currency, log: ex.rowLog, lineRows, exceptions, existingFile })

  const summary = [
    leftOut.length ? `Product not in the product list (kept as D in the sales ledger, not counted in any settlement): ${leftOut.slice(0, 12).join('; ')}${leftOut.length > 12 ? '; …' : ''}` : '',
    skipped ? `${skipped} row(s) skipped: ${ex.issues.slice(0, 8).map(i => `row ${i.row} ${i.reason}`).join('; ')}${skipped > 8 ? '; …' : ''}` : '',
    ex.duplicates.length ? `${ex.duplicates.length} repeated row(s) inside the file` : '',
    crossDup ? `${crossDup} line(s) already imported before` : '',
  ].filter(Boolean).join(' · ')
  if (!lineRows.length) {
    const m = 'No usable rows were found. ' + (summary || 'Check the column mapping.')
    return { ok: false, message: m, blocked: m, counts: tally, dry }
  }
  const status = (skipped || ex.duplicates.length) ? 'needs_review' as const : 'extracted' as const
  if (!attemptId) throw new Error('internal: a real extraction needs an attempt')
  try {
    // Stage everything under the attempt, then publish rows + review items + learned names + final status in one transaction.
    await stageAndPublish(admin as unknown as AttemptDb, attemptId, { lines: lineRows, exceptions, aliases: aliasWrites, status, note: summary, counts: tally, sourceRows })
  } catch (e) {
    const msg = (e as Error).message
    const clash = /dedupe_key|duplicate key/i.test(msg)
    if (/product_raw|"rate"|column .*rate/i.test(msg) && /does not exist|could not find/i.test(msg)) return { ok: false, message: 'Import failed and nothing was saved: the database is missing migration 44 (product, free quantity and rate on each line). Run it in Supabase, then extract again.', counts: none, dry, learned: [] }
    return { ok: false, message: 'Import failed and nothing was saved: ' + (clash ? 'another statement saved some of the same rows at the same moment. Retry: those rows will then be recognised as already imported.' : friendly(msg)), counts: none, dry, learned: [] }
  }
  return { ok: true, message: `Extracted ${lineRows.length} line(s): ${counts.matched} matched automatically, ${counts.exception} need review in Exceptions, ${counts.floating} floating (chemist not in master).`, counts: tally, dry, learned, leftOutProducts: leftOut.length }
}

/** The row-by-row account of the file: every data row ends up imported, held for review, duplicate, excluded or unreadable. */
async function buildSourceRows(o: {
  admin: { from: (t: string) => any }; orgId: string; fileId: string; currency: string; log: RowDraft[]
  lineRows: Record<string, unknown>[]; exceptions: Record<string, unknown>[]; existingFile: Map<string, string>
}): Promise<Record<string, unknown>[]> {
  const byKey = new Map<string, Record<string, unknown>>()
  for (const l of o.lineRows) byKey.set(String(l.dedupe_key), l)
  const exByLine = new Map<string, Record<string, unknown>>()
  for (const e of o.exceptions) if (e.line_id) exByLine.set(String(e.line_id), e)
  const ids = [...new Set([...o.existingFile.values()])]
  const names = new Map<string, string>()
  if (ids.length) {
    const { data } = await o.admin.from('statement_files').select('id,filename').eq('org_id', o.orgId).in('id', ids)
    for (const f of (data ?? []) as { id: string; filename: string }[]) names.set(f.id, f.filename)
  }
  return o.log.map(r => {
    let outcome: 'imported' | 'review' | 'duplicate' | 'excluded' | 'unreadable' = r.kind === 'line' ? 'imported' : r.kind
    let reason = r.reason
    let classification: string | null = null
    let lineId: string | null = null
    if (r.kind === 'line') {
      const prior = r.key ? o.existingFile.get(r.key) : undefined
      const line = r.key ? byKey.get(r.key) : undefined
      if (prior !== undefined) {
        outcome = 'duplicate'; reason = `Already imported from ${names.get(prior) ?? 'an earlier file'}; not counted again`
      } else if (line) {
        lineId = String(line.id); classification = String(line.match_status)
        const ex = exByLine.get(lineId)
        if (line.match_status === 'exception') { outcome = 'review'; reason = ex ? `${String(ex.kind)}${ex.detail ? ': ' + String(ex.detail) : ''}` : 'Chemist needs review' }
        else if (line.match_status === 'floating') reason = 'Chemist not in your master list (floating sale)'
        else if (line.match_status === 'no_product') reason = 'Product not in your product list (kept as D, not counted in a settlement)'
      } else {
        outcome = 'excluded'; reason = 'Not carried into the sales ledger'
      }
    }
    return {
      org_id: o.orgId, file_id: o.fileId, row_no: r.row, outcome, reason, classification, line_id: lineId,
      amount: r.amount, currency: o.currency, detail: r.detail,
      ...rowFields(r.detail),
    }
  })
}
