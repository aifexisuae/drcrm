'use server'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { runAI } from '@/lib/ai/router'
import { pdfToText } from '@/lib/statements/pdf-read'
import { chunkText, parseAiRows, rowsToCsv, SYSTEM_PROMPT, userPrompt, verifyRows } from '@/lib/statements/pdf'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { kindOf, readTable } from '@/lib/statements/read'
import { FIELD_LABEL, autoMap, detectHeaderRow, extractLines, missingRequired, toSavedMap, type ColumnMap, type DateOrder, type Field } from '@/lib/statements/parse'
import { buildIndex } from '@/lib/statements/match'
import { buildRows } from '@/lib/statements/build'
import { looksLikeRsm, parseRsmStockSale, rsmToCsv } from '@/lib/statements/rsm'
import { SS_LABEL, SS_SYSTEM_PROMPT, detectSsHeader, extractStockSale, missingSs, ssRowsToCsv, verifySsRows, type SsAiRow, type SsBasis, type SsField, type SsMap } from '@/lib/statements/stocksale'

const BUCKET = 'statements'
const MAX_BYTES = 4 * 1024 * 1024

async function ensureBucket() {
  const admin = supabaseAdmin()
  const { error } = await admin.storage.createBucket(BUCKET, { public: false })
  if (error && !/already exists|duplicate/i.test(error.message)) throw new Error('Storage is not available: ' + error.message)
  return admin
}

const Upload = z.object({
  distributor_id: z.string().uuid(),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['invoice', 'stock_sale']).default('invoice'),
  value_basis: z.enum(['ptr', 'nrv', 'statement']).default('ptr'),
})

export async function uploadStatement(slug: string, fd: FormData) {
  const path = `/o/${slug}/statements`
  const { sb, org } = await loadOrg(slug, path)
  const p = Upload.safeParse(fields(fd))
  const file = fd.get('file')
  if (!p.success) back(path, 'error', 'Choose the distributor and the statement period.')
  if (p.data.period_end < p.data.period_start) back(path, 'error', 'The period end cannot be before its start.')
  if (!(file instanceof File) || file.size === 0) back(path, 'error', 'Choose a file to upload.')
  if (file.size > MAX_BYTES) back(path, 'error', 'That file is over 4 MB. Split it by month and upload the parts.')
  const kind = kindOf(file.name)
  if (kind === 'unsupported') back(path, 'error', 'Upload a CSV, XLSX or PDF file.')
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }

  const buf = Buffer.from(await file.arrayBuffer())
  const sha = createHash('sha256').update(buf).digest('hex')
  const { data: dup } = await sb.from('statement_files').select('filename,period_start,period_end').eq('org_id', org.id).eq('sha256', sha).maybeSingle()
  if (dup) back(path, 'error', `This exact file was already uploaded as ${dup.filename} (${dup.period_start} to ${dup.period_end}).`)

  const safe = file.name.replace(/[^\w.\-]+/g, '_').slice(0, 100)
  const storage_path = `${org.id}/${sha.slice(0, 16)}/${safe}`
  let admin
  try { admin = await ensureBucket() } catch (e) { back(path, 'error', (e as Error).message) }
  const up = await admin.storage.from(BUCKET).upload(storage_path, buf, { contentType: file.type || 'application/octet-stream', upsert: false })
  if (up.error && !/exists/i.test(up.error.message)) back(path, 'error', 'Could not store the file: ' + up.error.message)

  const id = randomUUID()
  const { error } = await sb.from('statement_files').insert({
    id, org_id: org.id, distributor_id: p.data.distributor_id, filename: file.name, storage_path, sha256: sha,
    period_start: p.data.period_start, period_end: p.data.period_end, kind: p.data.kind, value_basis: p.data.kind === 'stock_sale' ? p.data.value_basis : 'ptr',
    status: kind === 'pdf' ? 'needs_review' : 'uploaded',
    error: kind === 'pdf' ? 'This is a PDF. Use “Read PDF with AI” on the next screen to turn it into rows you can review.' : null,
  })
  if (error) back(path, 'error', friendly(error.message))
  redirect(`/o/${slug}/statements/${id}?ok=${encodeURIComponent('Uploaded. Check the column mapping below, then extract.')}`)
}

// ---------------------------------------------------------------- extraction

const MapForm = z.object({ date_order: z.enum(['dmy', 'mdy', 'ymd']).default('dmy') })

export async function extractStatement(slug: string, fileId: string, fd: FormData) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('*').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  if (file.row_count) back(path, 'error', 'This file has already been extracted.')
  if (kindOf(file.filename) === 'pdf') back(path, 'error', 'Read the PDF with AI first, then confirm the columns.')

  const raw = fields(fd)
  const stock = file.kind === 'stock_sale'
  const order = MapForm.parse({ date_order: raw.date_order }).date_order as DateOrder
  const map: ColumnMap = {}
  const ssMap: SsMap = {}
  if (stock) {
    for (const f of Object.keys(SS_LABEL) as SsField[]) { const v = raw[`col_${f}`]; if (v !== undefined && /^\d+$/.test(v)) ssMap[f] = Number(v) }
    const miss = missingSs(ssMap, file.value_basis as SsBasis)
    if (miss.length) back(path, 'error', `Choose a column for: ${miss.map(m => SS_LABEL[m]).join(', ')}.`)
  } else {
    for (const f of Object.keys(FIELD_LABEL) as Field[]) {
      const v = raw[`col_${f}`]
      if (v !== undefined && /^\d+$/.test(v)) map[f] = Number(v)
    }
    const missing = missingRequired(map)
    if (missing.length) back(path, 'error', `Choose a column for: ${missing.map(m => FIELD_LABEL[m]).join(', ')}.`)
  }

  const admin = supabaseAdmin()
  const dl = await admin.storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) back(path, 'error', 'Could not read the stored file.')
  let rows: unknown[][]
  try { rows = await readTable(Buffer.from(await dl.data.arrayBuffer()), file.filename) } catch (e) { back(path, 'error', (e as Error).message) }
  const headerIdx = Number(raw.header_row ?? (stock ? detectSsHeader(rows.map(r => r.map(String))) : detectHeaderRow(rows.map(r => r.map(String)))))
  if (!(headerIdx >= 0)) back(path, 'error', 'Could not find the header row.')

  let ex: { lines: (ReturnType<typeof extractLines>['lines'][number] | ReturnType<typeof extractStockSale>['lines'][number])[]; issues: { row: number; reason: string }[]; duplicates: { row: number; key: string; same: boolean }[] }
  if (stock) {
    // Values come from the product master (or, for the "statement" basis, from the distributor's printed value). If any product or price is missing, nothing is saved, so no business is silently left out.
    const [{ data: prods }, { data: prs }] = await Promise.all([
      admin.from('products').select('id,code,name,pack,aliases').eq('org_id', org.id),
      admin.from('product_prices').select('product_id,valid_from,nrv,ptr').eq('org_id', org.id),
    ])
    const r = extractStockSale({
      rows, headerIdx, map: ssMap, distributorId: file.distributor_id, periodStart: file.period_start, periodEnd: file.period_end,
      products: (prods ?? []).map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack, aliases: p.aliases ?? [] })),
      prices: (prs ?? []).map(p => ({ product_id: p.product_id, valid_from: p.valid_from, nrv: Number(p.nrv), ptr: Number(p.ptr) })),
      basis: (['nrv', 'statement'].includes(file.value_basis) ? file.value_basis : 'ptr') as SsBasis,
    })
    if (r.problem.unknown.length || r.problem.noPrice.length) {
      const parts = [
        r.problem.unknown.length ? `${r.problem.unknown.length} product(s) are not in the product list: ${r.problem.unknown.slice(0, 12).join(', ')}${r.problem.unknown.length > 12 ? ', …' : ''}.` : '',
        r.problem.noPrice.length ? `No price is in force on ${file.period_end} for: ${r.problem.noPrice.slice(0, 12).join(', ')}.` : '',
      ].filter(Boolean).join(' ')
      back(path, 'error', `Nothing was imported. ${parts} Add or import them under Products, then extract again.`)
    }
    ex = { lines: r.lines, issues: r.issues, duplicates: [] }
  } else {
    ex = extractLines({ rows, headerIdx, map, dateOrder: order, distributorId: file.distributor_id, periodStart: file.period_start, periodEnd: file.period_end })
  }

  // Lines already imported from another file (overlapping periods) are duplicates, never counted twice.
  const keys = ex.lines.map(l => l.dedupe_key)
  const existing = new Set<string>()
  for (let i = 0; i < keys.length; i += 500) {
    const { data } = await admin.from('statement_lines').select('dedupe_key').eq('org_id', org.id).in('dedupe_key', keys.slice(i, i + 500))
    for (const r of data ?? []) existing.add(r.dedupe_key)
  }
  const fresh = ex.lines.filter(l => !existing.has(l.dedupe_key))
  const crossDup = ex.lines.length - fresh.length

  // Matching reference data and the organisation's confidence threshold.
  const [{ data: phs }, { data: als }, { data: rule }] = await Promise.all([
    admin.from('pharmacies').select('id,registered_name,trading_name,tax_id,active,address').eq('org_id', org.id),
    admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id),
    admin.from('rule_versions').select('match_threshold').eq('org_id', org.id).eq('status', 'active').maybeSingle(),
  ])
  const idx = buildIndex(phs ?? [], als ?? [])
  const threshold = Number(rule?.match_threshold ?? 85)

  const { lineRows, exceptions, counts } = buildRows({ lines: fresh, idx, threshold, orgId: org.id, currency: org.reporting_currency, file, newId: randomUUID })
  // Duplicates: kept out of the ledger, but recorded so nobody wonders where a row went.
  for (const d of ex.duplicates.slice(0, 100)) exceptions.push({ org_id: org.id, kind: d.same ? 'duplicate' : 'conflict', detail: `Row ${d.row} of ${file.filename} repeats ${d.key.split('|').slice(1).join(' / ')}${d.same ? '' : ' with a different value'}` })
  if (crossDup) exceptions.push({ org_id: org.id, kind: 'duplicate', detail: `${crossDup} line(s) in ${file.filename} were already imported from an earlier file and were not counted again` })

  for (let i = 0; i < lineRows.length; i += 500) {
    const { error } = await sb.from('statement_lines').insert(lineRows.slice(i, i + 500))
    if (error) {
      // Roll back what was inserted by this run so the file can be retried cleanly.
      await admin.from('statement_lines').delete().eq('file_id', file.id)
      back(path, 'error', 'Import failed and nothing was saved: ' + friendly(error.message))
    }
  }
  if (lineRows.length) for (let i = 0; i < exceptions.length; i += 500) await admin.from('match_exceptions').insert(exceptions.slice(i, i + 500))

  const skipped = ex.issues.length
  const summary = [
    skipped ? `${skipped} row(s) skipped: ${ex.issues.slice(0, 8).map(i => `row ${i.row} ${i.reason}`).join('; ')}${skipped > 8 ? '; …' : ''}` : '',
    ex.duplicates.length ? `${ex.duplicates.length} repeated row(s) inside the file` : '',
    crossDup ? `${crossDup} line(s) already imported before` : '',
  ].filter(Boolean).join(' · ')
  const status = lineRows.length === 0 ? 'failed' : (skipped || ex.duplicates.length) ? 'needs_review' : 'extracted'
  await sb.from('statement_files').update({ status, row_count: lineRows.length, error: summary || null }).eq('id', file.id)
  {
    const hdr = rows[headerIdx].map(String)
    const { data: cur } = await admin.from('distributors').select('statement_map').eq('id', file.distributor_id).eq('org_id', org.id).maybeSingle()
    const old = (cur?.statement_map ?? {}) as Record<string, unknown>
    const next = stock
      ? { ...old, ss: { headers: Object.fromEntries(Object.entries(ssMap).filter(([, i]) => i !== undefined).map(([f, i]) => [f, hdr[i as number]])) } }
      : { ...toSavedMap(hdr, map, order), ...(old.ss ? { ss: old.ss } : {}) }
    await admin.from('distributors').update({ statement_map: next }).eq('id', file.distributor_id).eq('org_id', org.id)
  }
  if (!lineRows.length) back(path, 'error', 'No usable rows were found. ' + (summary || 'Check the column mapping.'))
  back(path, 'ok', `Extracted ${lineRows.length} line(s): ${counts.matched} matched automatically, ${counts.exception} need review in Exceptions.`)
}

export async function downloadOriginal(slug: string, fileId: string) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.view') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('id,filename,storage_path,original_path').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  const signed = await supabaseAdmin().storage.from(BUCKET).createSignedUrl(file.original_path ?? file.storage_path, 60, { download: file.original_path ? file.filename.replace(/\.extracted\.csv$/i, '') : file.filename })
  if (signed.error || !signed.data) back(path, 'error', 'Could not prepare the download.')
  await sb.rpc('log_event', { p_org: org.id, p_action: 'download', p_entity: 'statement_file', p_entity_id: file.id, p_details: { filename: file.filename } })
  redirect(signed.data.signedUrl)
}

// ---------------------------------------------------------------- PDF → rows (AI)

export async function convertPdf(slug: string, fileId: string) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('*').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file || kindOf(file.filename) !== 'pdf') back(path, 'error', 'This file is not a PDF.')
  const admin = supabaseAdmin()
  const dl = await admin.storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) back(path, 'error', 'Could not read the stored file.')
  let text = ''
  try { text = await pdfToText(Buffer.from(await dl.data.arrayBuffer())) } catch { back(path, 'error', 'The PDF could not be opened. It may be damaged or password protected.') }
  if (text.replace(/\s/g, '').length < 40) back(path, 'error', 'This PDF has no readable text (it is probably a scan). Ask the distributor for an Excel / CSV file, or a text-based PDF.')

  const storeConverted = async (csvBody: string, note: string) => {
    const csvName = `${file.filename}.extracted.csv`
    const csvPath = `${org.id}/${String(file.sha256).slice(0, 16)}/${csvName.replace(/[^A-Za-z0-9._-]+/g, '_')}`
    const up = await admin.storage.from(BUCKET).upload(csvPath, Buffer.from(csvBody, 'utf8'), { contentType: 'text/csv', upsert: true })
    if (up.error) back(path, 'error', 'Could not store the converted rows: ' + up.error.message)
    const { error } = await sb.from('statement_files').update({ original_path: file.storage_path, storage_path: csvPath, filename: csvName, status: 'uploaded', error: note }).eq('id', file.id).eq('org_id', org.id)
    if (error) back(path, 'error', friendly(error.message))
  }

  // A stock-and-sale print-out in the known layout is read directly, without AI: every chemist subtotal and the grand total must add up.
  let rsmWhy = ''
  if (file.kind === 'stock_sale' && looksLikeRsm(text)) {
    const r = parseRsmStockSale(text)
    if (r.ok) {
      await storeConverted(rsmToCsv(r.rows), `Read directly from the PDF (no AI): ${r.rows.length} product line(s) for ${r.chemists} chemist(s), total ${r.total.toFixed(2)}, which matches the total printed on the report. Compare the preview with the PDF before extracting.`)
      await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.pdf_read', p_entity: 'statement_file', p_entity_id: file.id, p_details: { method: 'direct', rows: r.rows.length, chemists: r.chemists, total: r.total } })
      back(path, 'ok', `PDF read: ${r.rows.length} lines, total ${r.total.toFixed(2)} (matches the report). Check the rows below, then extract.`)
    }
    rsmWhy = r.reason
  }
  try { await assertPerm(sb, org.id, 'ai.use') } catch (e) {
    back(path, 'error', rsmWhy ? `The report layout was recognised but did not add up (${rsmWhy}), and the AI reader is not available to you. ${(e as Error).message}` : (e as Error).message)
  }

  const { chunks, truncated } = chunkText(text)
  const results = await Promise.all(chunks.map(c => runAI({
    orgId: org.id, userId: user.id, purpose: 'statement_pdf', light: true,
    messages: [{ role: 'system', content: file.kind === 'stock_sale' ? SS_SYSTEM_PROMPT : SYSTEM_PROMPT }, { role: 'user', content: userPrompt(c) }],
  })))
  const failed = results.filter(r => !r.ok).length
  if (failed === results.length) {
    const why = results[0]?.trail.map(t => `${t.label}: ${t.outcome}${t.detail ? ' (' + t.detail + ')' : ''}`).join('; ') || 'no model configured'
    back(path, 'error', 'No AI model could read the PDF. ' + why.slice(0, 250))
  }
  const proposed = results.flatMap(r => (r.ok ? parseAiRows(r.text ?? '') : []))
  const stockPdf = file.kind === 'stock_sale'
  const { ok, rejected } = stockPdf ? verifySsRows(proposed as unknown as SsAiRow[], text) : verifyRows(proposed, text)
  if (!ok.length) back(path, 'error', 'The AI did not find any rows that match the PDF text. Try an Excel / CSV version.')
  const csvBody = stockPdf ? ssRowsToCsv(ok as SsAiRow[]) : rowsToCsv(ok as ReturnType<typeof verifyRows>['ok'])
  const note = [
    `Read from the PDF with AI: ${ok.length} row(s) kept.`,
    rejected.length ? `${rejected.length} row(s) dropped because they did not match the PDF text.` : '',
    failed ? `${failed} part(s) of the PDF could not be read.` : '',
    truncated ? 'The PDF is long: only the first part was read.' : '',
    rsmWhy ? `The report layout was recognised but did not add up (${rsmWhy}), so the AI reader was used instead.` : '',
    'Compare the preview with the PDF before extracting.',
  ].filter(Boolean).join(' ')
  await storeConverted(csvBody, note)
  back(path, 'ok', 'PDF read. Check the rows below against the original, then extract.')
}
