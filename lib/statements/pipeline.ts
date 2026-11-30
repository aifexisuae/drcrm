import { chunk, mapPool, pageAllWaves } from '@/lib/parallel'
import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { friendly } from '@/lib/forms'
import { runAI } from '@/lib/ai/router'
import { pdfToText, pdfToGrid } from '@/lib/statements/pdf-read'
import { runProfile, validateProfile } from '@/lib/statements/layout'
import { learnProfile } from '@/lib/statements/layout-ai'
import { chunkText, parseAiRows, rowsToCsv, SYSTEM_PROMPT, userPrompt, verifyRows } from '@/lib/statements/pdf'
import { extractLines, type ColumnMap, type DateOrder } from '@/lib/statements/parse'
import { buildIndex } from '@/lib/statements/match'
import { buildRows } from '@/lib/statements/build'
import { looksLikeRsm, parseRsmGrid, parseRsmStockSale, rsmToCsv } from '@/lib/statements/rsm'
import { collectUnknown, proposeAll, aliasesFor, describe } from '@/lib/statements/product-learn'
import { buildProductIndex, SS_SYSTEM_PROMPT, extractStockSale, ssRowsToCsv, verifySsRows, type SsAiRow, type SsBasis, type SsMap } from '@/lib/statements/stocksale'
import { kindOf } from '@/lib/statements/read'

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
  const limit = o.maxBytes ?? MAX_BYTES
  if (buf.length > limit) return { ok: false, duplicate: null, error: `That file is over ${Math.round(limit / 1048576)} MB. Split it by month and upload the parts.` }
  if (o.periodEnd < o.periodStart) return { ok: false, duplicate: null, error: 'The period end cannot be before its start.' }
  const sha = createHash('sha256').update(buf).digest('hex')
  const { data: dup } = await db.from('statement_files').select('id,filename,period_start,period_end').eq('org_id', orgId).eq('sha256', sha).maybeSingle()
  if (dup) return { ok: false, duplicate: dup, error: `This exact file was already uploaded as ${dup.filename} (${dup.period_start} to ${dup.period_end}).` }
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
  return { ok: true, id, pdf: type === 'pdf' }
}

// ---------------------------------------------------------------- PDF → rows

export type ReadPdfResult = { ok: true; method: 'direct' | 'profile' | 'learned' | 'ai'; proved: boolean; rows: number; note: string; message: string } | { ok: false; error: string }

/** Turns a stored PDF into a CSV of rows to review. A known layout is read directly and proved; otherwise the AI reads it and every row is checked against the PDF text. */
export async function readPdfFile(o: {
  admin: SupabaseClient; db: SupabaseClient; org: Org; userId: string | null; file: FileRow
  ai: { allowed: boolean; denied?: string }
}): Promise<ReadPdfResult> {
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
    const { data: saved } = await admin.from('statement_layouts').select('id, distributor_id, profile, times_used').eq('org_id', org.id).eq('status', 'active').order('last_used_at', { ascending: false, nullsFirst: false }).limit(12)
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
  if (!o.ai.allowed) {
    return { ok: false, error: rsmWhy ? `The report layout was recognised but did not add up (${rsmWhy}), and the AI reader is not available. ${o.ai.denied ?? ''}`.trim() : (o.ai.denied ?? 'The AI reader is not available.') }
  }

  // 3. A layout nobody has taught us yet: the AI describes it from a small masked sample, code reads the whole file and must prove it.
  let learnWhy = ''
  const learnBy = Date.now() + 110_000  // layout learning may use at most ~2 minutes in total, however many attempts it makes
  if (stockSale) {
    const g = await getGrid()
    if (g.length) {
      const learned = await learnProfile({ rows: g, ask: async messages => { const r = await runAI({ orgId: org.id, userId: o.userId, purpose: 'statement_layout', light: false, messages, deadline: learnBy }); return r.ok ? (r.text ?? null) : null } })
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

  const { chunks, truncated } = chunkText(text)
  const results = await mapPool(chunks, 3, c => runAI({
    orgId: org.id, userId: o.userId, purpose: 'statement_pdf', light: true, deadline,
    messages: [{ role: 'system', content: file.kind === 'stock_sale' ? SS_SYSTEM_PROMPT : SYSTEM_PROMPT }, { role: 'user', content: userPrompt(c) }],
  }))
  const failed = results.filter(r => !r.ok).length
  if (failed === results.length) {
    const why = results[0]?.trail.map(t => `${t.label}: ${t.outcome}${t.detail ? ' (' + t.detail + ')' : ''}`).join('; ') || 'no model configured'
    return { ok: false, error: 'No AI model could read the PDF. ' + why.slice(0, 250) }
  }
  const proposed = results.flatMap(r => (r.ok ? parseAiRows(r.text ?? '') : []))
  const stockPdf = file.kind === 'stock_sale'
  const { ok, rejected } = stockPdf ? verifySsRows(proposed as unknown as SsAiRow[], text) : verifyRows(proposed, text)
  if (!ok.length) return { ok: false, error: 'The AI did not find any rows that match the PDF text. Try an Excel / CSV version.' }
  const csvBody = stockPdf ? ssRowsToCsv(ok as SsAiRow[]) : rowsToCsv(ok as ReturnType<typeof verifyRows>['ok'])
  const note = [
    `Read from the PDF with AI: ${ok.length} row(s) kept.`,
    rejected.length ? `${rejected.length} row(s) dropped because they did not match the PDF text.` : '',
    failed ? `${failed} part(s) of the PDF could not be read.` : '',
    truncated ? 'The PDF is long: only the first part was read.' : '',
    learnWhy ? `A layout could not be proved (${learnWhy}), so rows were read in parts by AI and are not proved.` : '',
    rsmWhy ? `The report layout was recognised but did not add up (${rsmWhy}), so the AI reader was used instead.` : '',
    'Compare the preview with the PDF before extracting.',
  ].filter(Boolean).join(' ')
  const bad = await store(csvBody, note)
  if (bad) return { ok: false, error: bad }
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
  counts: { lines: number; matched: number; exception: number; floating: number; skipped: number; repeated: number; alreadyImported: number }
  dry: boolean
}
const none = { lines: 0, matched: 0, exception: 0, floating: 0, skipped: 0, repeated: 0, alreadyImported: 0 }

/** Reads the rows of a stored statement into statement_lines (and review items). With `dry` nothing is written: the same counts are returned so a caller can decide whether it is clean. */
export async function extractFile(o: {
  admin: SupabaseClient; db: SupabaseClient; org: Org; file: FileRow; rows: unknown[][]; headerIdx: number
  map: ColumnMap; ssMap: SsMap; order: DateOrder; dry?: boolean
  /** 'apply': names that clearly belong to a product (name and price agree) are tied to it automatically. 'suggest' (default): only suggested to a person. */
  learnProducts?: 'apply' | 'suggest'
  /** Leave out the rows of products that are not in the product list (and say so), instead of refusing the whole file. */
  skipUnknown?: boolean
}): Promise<ExtractResult> {
  const { admin, db, org, file, rows, headerIdx, map, ssMap, order } = o
  const dry = !!o.dry
  const stock = file.kind === 'stock_sale'
  const learned: string[] = []
  let leftOut: string[] = []
  let leftLines: ReturnType<typeof extractStockSale>['leftOut'] = []
  let ex: { lines: ReturnType<typeof extractLines>['lines'] | ReturnType<typeof extractStockSale>['lines']; issues: { row: number; reason: string }[]; duplicates: { row: number; key: string; same: boolean }[] }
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
          if (!dry) {
            const { error } = await admin.from('products').update({ aliases: [...target.aliases, ...add] }).eq('org_id', org.id).eq('id', target.id)
            if (error) continue
          }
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
    ex = { lines: r.lines, issues: r.issues, duplicates: [] }
    if (o.skipUnknown) leftLines = r.leftOut
    if (o.skipUnknown && r.problem.unknown.length) leftOut = r.problem.unknown.map(k => `${k} (${r.problem.unknownDetail[k]?.rows ?? 0} row${(r.problem.unknownDetail[k]?.rows ?? 0) === 1 ? '' : 's'}, value ${Math.round((r.problem.unknownDetail[k]?.value ?? 0) * 100) / 100})`)
  } else {
    ex = extractLines({ rows, headerIdx, map, dateOrder: order, distributorId: file.distributor_id, periodStart: file.period_start, periodEnd: file.period_end })
  }

  // Lines already imported from another file (overlapping periods) are duplicates, never counted twice.
  const keys = [...ex.lines, ...leftLines].map(l => l.dedupe_key)
  const existing = new Set<string>()
  await mapPool(chunk(keys, 100), 6, async part => {
    const { data } = await admin.from('statement_lines').select('dedupe_key').eq('org_id', org.id).in('dedupe_key', part)
    for (const r of data ?? []) existing.add(r.dedupe_key)
  })
  const fresh = ex.lines.filter(l => !existing.has(l.dedupe_key))
  const freshLeft = leftLines.filter(l => !existing.has(l.dedupe_key))
  const crossDup = ex.lines.length - fresh.length

  // Hosted Supabase returns at most 1000 rows per request, so master lists are read page by page.
  const pages = pageAllWaves
  const [phs, als, { data: rule }, dcs] = await Promise.all([
    pages((a, b) => admin.from('pharmacies').select('id,registered_name,trading_name,tax_id,active,address').eq('org_id', org.id).order('id').range(a, b)),
    pages((a, b) => admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id).order('id').range(a, b)),
    admin.from('rule_versions').select('match_threshold').eq('org_id', org.id).eq('status', 'active').maybeSingle(),
    pages((a, b) => admin.from('pharmacy_distributors').select('distributor_id,pharmacy_id,distributor_code').eq('org_id', org.id).eq('distributor_id', file.distributor_id).not('distributor_code', 'is', null).order('pharmacy_id').range(a, b)),
  ])
  const idx = buildIndex(phs, als, dcs)
  const threshold = Number(rule?.match_threshold ?? 85)
  const { lineRows, exceptions, counts } = buildRows({ lines: fresh, idx, threshold, orgId: org.id, currency: org.reporting_currency, file: file as { id: string; distributor_id: string }, newId: randomUUID })
  // Rows of products that are not in the list: kept for reporting as category D (never counted in a settlement). The chemist is matched when it can be, but no exception is raised for it.
  const left = buildRows({ lines: freshLeft, idx, threshold, orgId: org.id, currency: org.reporting_currency, file: file as { id: string; distributor_id: string }, newId: randomUUID })
  for (const r of left.lineRows) { r.match_status = 'no_product'; lineRows.push(r) }
  const skipped = ex.issues.length
  const tally = { lines: lineRows.length, matched: counts.matched, exception: counts.exception, floating: counts.floating, skipped, repeated: ex.duplicates.length, alreadyImported: crossDup }
  if (dry) return { ok: true, message: `Would extract ${lineRows.length} line(s): ${counts.matched} matched, ${counts.exception} to review, ${counts.floating} floating.`, counts: tally, dry, learned }

  for (const d of ex.duplicates.slice(0, 100)) exceptions.push({ org_id: org.id, kind: d.same ? 'duplicate' : 'conflict', detail: `Row ${d.row} of ${file.filename} repeats ${d.key.split('|').slice(1).join(' / ')}${d.same ? '' : ' with a different value'}` })
  if (crossDup) exceptions.push({ org_id: org.id, kind: 'duplicate', detail: `${crossDup} line(s) in ${file.filename} were already imported from an earlier file and were not counted again` })

  try {
    await mapPool(chunk(lineRows, 500), 4, async part => {
      const { error } = await db.from('statement_lines').insert(part)
      if (error) throw new Error(error.message)
    })
  } catch (e) {
    // Roll back what was inserted by this run so the file can be retried cleanly.
    await admin.from('statement_lines').delete().eq('file_id', file.id)
    return { ok: false, message: 'Import failed and nothing was saved: ' + friendly((e as Error).message), counts: none, dry }
  }
  if (lineRows.length) await mapPool(chunk(exceptions, 500), 4, async part => { await admin.from('match_exceptions').insert(part) })

  const summary = [
    leftOut.length ? `Product not in the product list (kept as D in the sales ledger, not counted in any settlement): ${leftOut.slice(0, 12).join('; ')}${leftOut.length > 12 ? '; …' : ''}` : '',
    skipped ? `${skipped} row(s) skipped: ${ex.issues.slice(0, 8).map(i => `row ${i.row} ${i.reason}`).join('; ')}${skipped > 8 ? '; …' : ''}` : '',
    ex.duplicates.length ? `${ex.duplicates.length} repeated row(s) inside the file` : '',
    crossDup ? `${crossDup} line(s) already imported before` : '',
  ].filter(Boolean).join(' · ')
  const status = lineRows.length === 0 ? 'failed' : (skipped || ex.duplicates.length) ? 'needs_review' : 'extracted'
  await db.from('statement_files').update({ status, row_count: lineRows.length, error: summary || null }).eq('id', file.id)
  if (!lineRows.length) {
    const m = 'No usable rows were found. ' + (summary || 'Check the column mapping.')
    return { ok: false, message: m, blocked: m, counts: tally, dry }
  }
  return { ok: true, message: `Extracted ${lineRows.length} line(s): ${counts.matched} matched automatically, ${counts.exception} need review in Exceptions, ${counts.floating} floating (chemist not in master).`, counts: tally, dry, learned, leftOutProducts: leftOut.length }
}
