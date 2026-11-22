'use server'
import { z } from 'zod'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { kindOf, readTable } from '@/lib/statements/read'
import { FIELD_LABEL, autoMap, detectHeaderRow, missingRequired, toSavedMap, type ColumnMap, type DateOrder, type Field } from '@/lib/statements/parse'
import { BUCKET, extractFile, readPdfFile, storeStatement } from '@/lib/statements/pipeline'
import { planSave } from '@/lib/statements/review-save'
import { SS_LABEL, detectSsHeader, missingSs, type SsBasis, type SsField, type SsMap } from '@/lib/statements/stocksale'

const Upload = z.object({
  distributor_id: z.string().uuid(),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(['invoice', 'stock_sale']).default('invoice'),
  value_basis: z.enum(['ptr', 'nrv', 'statement']).default('ptr'),
})

export async function uploadStatement(slug: string, fd: FormData) {
  const path = `/o/${slug}/statements`
  const { sb, org, user } = await loadOrg(slug, path)
  const p = Upload.safeParse(fields(fd))
  const file = fd.get('file')
  if (!p.success) back(path, 'error', 'Choose the distributor and the statement period.')
  if (!(file instanceof File) || file.size === 0) back(path, 'error', 'Choose a file to upload.')
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const r = await storeStatement({
    admin: supabaseAdmin(), db: sb, orgId: org.id, distributorId: p.data.distributor_id, periodStart: p.data.period_start, periodEnd: p.data.period_end,
    kind: p.data.kind, valueBasis: p.data.value_basis, filename: file.name, buf: Buffer.from(await file.arrayBuffer()), contentType: file.type, uploadedBy: user.id,
  })
  if (!r.ok) back(path, 'error', r.error)
  redirect(`/o/${slug}/statements/${r.id}?ok=${encodeURIComponent('Uploaded. Check the column mapping below, then extract.')}`)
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

  const r = await extractFile({ admin, db: sb, org: org as { id: string; reporting_currency: string }, file, rows, headerIdx, map, ssMap, order })
  if (r.ok) {
    // Remember the confirmed columns for this distributor so next time they are applied automatically.
    const hdr = rows[headerIdx].map(String)
    const { data: cur } = await admin.from('distributors').select('statement_map').eq('id', file.distributor_id).eq('org_id', org.id).maybeSingle()
    const old = (cur?.statement_map ?? {}) as Record<string, unknown>
    const next = stock
      ? { ...old, ss: { headers: Object.fromEntries(Object.entries(ssMap).filter(([, i]) => i !== undefined).map(([f, i]) => [f, hdr[i as number]])) } }
      : { ...toSavedMap(hdr, map, order), ...(old.ss ? { ss: old.ss } : {}) }
    await admin.from('distributors').update({ statement_map: next }).eq('id', file.distributor_id).eq('org_id', org.id)
  }
  back(path, r.ok ? 'ok' : 'error', r.message)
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
  if (!file) back(path, 'error', 'File not found.')
  let ai: { allowed: boolean; denied?: string } = { allowed: true }
  try { await assertPerm(sb, org.id, 'ai.use') } catch (e) { ai = { allowed: false, denied: (e as Error).message } }
  const r = await readPdfFile({ admin: supabaseAdmin(), db: sb, org: org as { id: string; reporting_currency: string }, userId: user.id, file, ai })
  if (!r.ok) back(path, 'error', r.error)
  if (r.method === 'direct') await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.pdf_read', p_entity: 'statement_file', p_entity_id: file.id, p_details: { method: 'direct', rows: r.rows } })
  back(path, 'ok', r.message)
}


// ---------------------------------------------------------------- match review

/** Saves what a person chose on the match review screen: product names become aliases, chemist codes are tied to the chosen pharmacy. Nothing is imported here. */
export async function saveMatches(slug: string, fileId: string, fd: FormData) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('id,distributor_id').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  const raw = fields(fd)
  const productPicks: { productId: string; name: string; code: string }[] = []
  const chemistPicks: { pharmacyId: string; raw: string }[] = []
  for (const [k, v] of Object.entries(raw)) {
    const m = /^(p|c)_(\d+)$/.exec(k)
    if (!m || !/^[0-9a-f-]{36}$/i.test(v)) continue
    if (m[1] === 'p') productPicks.push({ productId: v, name: raw[`pn_${m[2]}`] ?? '', code: raw[`pc_${m[2]}`] ?? '' })
    else chemistPicks.push({ pharmacyId: v, raw: raw[`cr_${m[2]}`] ?? '' })
  }
  if (!productPicks.length && !chemistPicks.length) back(path, 'error', 'Choose at least one match to save.')
  if (chemistPicks.length) { try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path, 'error', (e as Error).message) } }

  const admin = supabaseAdmin()
  const [{ data: prods }, { data: codes }, { data: als }] = await Promise.all([
    admin.from('products').select('id,code,name,pack,aliases').eq('org_id', org.id).limit(5000),
    admin.from('pharmacy_distributors').select('pharmacy_id,distributor_code').eq('org_id', org.id).eq('distributor_id', file.distributor_id).limit(20000),
    admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id).limit(20000),
  ])
  const { normCode } = await import('@/lib/statements/match')
  const owners = new Map<string, string>()
  for (const c of codes ?? []) if (c.distributor_code) owners.set(normCode(c.distributor_code), c.pharmacy_id)
  const plan = planSave({
    products: (prods ?? []).map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack, aliases: p.aliases ?? [] })),
    productPicks, chemistPicks, codeRows: codes ?? [], otherCodeOwners: owners, aliasOwners: new Map((als ?? []).map(a => [a.normalized, a.pharmacy_id])),
  })
  let failed = 0
  for (const a of plan.productAliases) {
    const cur = (prods ?? []).find(p => p.id === a.productId)
    const { error } = await admin.from('products').update({ aliases: [...(cur?.aliases ?? []), ...a.aliases] }).eq('org_id', org.id).eq('id', a.productId)
    if (error) failed++
  }
  for (const c of plan.codeUpserts) {
    const { data: ex } = await admin.from('pharmacy_distributors').select('pharmacy_id').eq('org_id', org.id).eq('pharmacy_id', c.pharmacyId).eq('distributor_id', file.distributor_id).maybeSingle()
    const { error } = ex
      ? await admin.from('pharmacy_distributors').update({ distributor_code: c.code }).eq('org_id', org.id).eq('pharmacy_id', c.pharmacyId).eq('distributor_id', file.distributor_id)
      : await admin.from('pharmacy_distributors').insert({ org_id: org.id, pharmacy_id: c.pharmacyId, distributor_id: file.distributor_id, distributor_code: c.code })
    if (error) failed++
  }
  if (plan.pharmacyAliases.length) {
    const { error } = await admin.from('pharmacy_aliases').insert(plan.pharmacyAliases.map(a => ({ org_id: org.id, pharmacy_id: a.pharmacyId, alias: a.alias, normalized: a.normalized })))
    if (error) failed++
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.matches_saved', p_entity: 'statement_file', p_entity_id: file.id, p_details: { products: plan.productAliases.length, chemist_codes: plan.codeUpserts.length, chemist_aliases: plan.pharmacyAliases.length, skipped: plan.skipped.length } })
  const bits = [
    plan.productAliases.length ? `${plan.productAliases.length} product(s) learned` : '',
    plan.codeUpserts.length ? `${plan.codeUpserts.length} chemist code(s) saved` : '',
    plan.pharmacyAliases.length ? `${plan.pharmacyAliases.length} chemist name(s) saved` : '',
  ].filter(Boolean).join(', ')
  const note = [plan.skipped.length ? ` Not saved: ${plan.skipped.slice(0, 3).join('; ')}${plan.skipped.length > 3 ? '…' : ''}.` : '', failed ? ` ${failed} change(s) failed.` : ''].join('')
  back(path, failed ? 'error' : 'ok', `${bits || 'Nothing new to save'}.${note} Review the rest, then extract.`)
}
