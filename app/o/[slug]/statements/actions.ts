'use server'
import { z } from 'zod'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { kindOf, readTable } from '@/lib/statements/read'
import { FIELD_LABEL, autoMap, detectHeaderRow, missingRequired, toSavedMap, type ColumnMap, type DateOrder, type Field } from '@/lib/statements/parse'
import { BUCKET, extractFile, readPdfFile, storeStatement } from '@/lib/statements/pipeline'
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
