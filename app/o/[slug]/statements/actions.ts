'use server'
import { loadScopedAliases } from '@/lib/statements/mappings'
import { z } from 'zod'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { kindOf, readTable } from '@/lib/statements/read'
import { FIELD_LABEL, autoMap, detectHeaderRow, missingRequired, toSavedMap, type ColumnMap, type DateOrder, type Field } from '@/lib/statements/parse'
import { BUCKET, extractFile, readPdfFile, storeStatement } from '@/lib/statements/pipeline'
import { resetFiles } from '@/lib/statements/reset'
import { reapStale, type AttemptDb } from '@/lib/statements/attempt'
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
  const path = `/o/${slug}/agent?setup=manual`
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
  const { sb, org, user } = await loadOrg(slug, path)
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

  const r = await extractFile({ admin, db: sb, org: org as { id: string; reporting_currency: string }, file, rows, headerIdx, map, ssMap, order, skipUnknown: raw.skip_unknown === 'on', attempt: { source: 'manual', userId: user.id, label: null } })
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

/** Retries a failed or interrupted extraction on the same stored file, with the column choices of the last attempt. Nothing is uploaded again. */
export async function retryStatement(slug: string, fileId: string) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('*').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  if (file.row_count) back(path, 'error', 'This file already has its result; there is nothing to retry.')
  const admin = supabaseAdmin()
  await reapStale(admin as unknown as AttemptDb, org.id, fileId)
  const { data: last } = await sb.from('statement_attempts').select('status,params').eq('org_id', org.id).eq('file_id', fileId).order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (last?.status === 'processing') back(path, 'ok', 'This file is still being processed. This page will show the outcome.')
  const prm = (last?.params ?? {}) as { map?: ColumnMap; ssMap?: SsMap; order?: DateOrder; headerIdx?: number; skipUnknown?: boolean; learnProducts?: 'apply' | 'suggest' }
  if (!last || prm.headerIdx === undefined || !(prm.map || prm.ssMap)) back(path, 'error', 'There are no saved column choices for this file yet. Choose the columns below and extract.')
  const dl = await admin.storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) back(path, 'error', 'Could not read the stored file.')
  let rows: unknown[][]
  try { rows = await readTable(Buffer.from(await dl.data.arrayBuffer()), file.filename) } catch (e) { back(path, 'error', (e as Error).message) }
  const r = await extractFile({
    admin, db: sb, org: org as { id: string; reporting_currency: string }, file, rows, headerIdx: prm.headerIdx!, map: prm.map ?? {}, ssMap: prm.ssMap ?? {}, order: prm.order ?? 'dmy',
    skipUnknown: !!prm.skipUnknown, learnProducts: prm.learnProducts, attempt: { source: 'manual', userId: user.id, label: 'retry' },
  })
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
  let r: Awaited<ReturnType<typeof readPdfFile>>
  // A failed read is saved on the statement, so the reason is still there if the person left the page while it ran (the redirect message would be lost).
  const remember = async (why: string) => { await sb.from('statement_files').update({ error: ('The last attempt to read this PDF did not work: ' + why).slice(0, 600) }).eq('id', fileId).eq('org_id', org.id) }
  try { r = await readPdfFile({ admin: supabaseAdmin(), db: sb, org: org as { id: string; reporting_currency: string }, userId: user.id, file, ai }) }
  catch (e) { const why = 'The PDF could not be read: ' + ((e as Error).message || 'unexpected error').slice(0, 200) + '. Try again, or upload an Excel / CSV version.'; await remember(why); back(path, 'error', why) }
  if (!r.ok) { await remember(r.error); back(path, 'error', r.error) }
  if (r.method === 'direct') await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.pdf_read', p_entity: 'statement_file', p_entity_id: file.id, p_details: { method: 'direct', rows: r.rows } })
  back(path, 'ok', r.message)
}


// ---------------------------------------------------------------- match review

type Mode = 'save' | 'accept_all' | 'reject_all' | 'reset' | 'apply'
const UUID = /^[0-9a-f-]{36}$/i

/** The match review screen. Decisions are kept as a draft (nothing in the master data changes) until "apply": then every accepted row writes its alias / distributor code. */
export async function reviewAction(slug: string, fileId: string, mode: Mode, scope: 'product' | 'chemist' | 'all', fd: FormData) {
  const path = `/o/${slug}/statements/${fileId}`
  // A button that acts on one tab comes back to that tab, not to the first one.
  const here = scope === 'all' ? path : `${path}?tab=${scope === 'product' ? 'products' : 'chemists'}`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(here, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('id,distributor_id').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(here, 'error', 'File not found.')
  const raw = fields(fd)

  type Row = { kind: 'product' | 'chemist'; key: string; label: string; target: string | null; decision: 'pending' | 'accepted' | 'rejected' }
  const rows: Row[] = []
  const dec = (v: string | undefined): Row['decision'] => (v === 'accepted' || v === 'rejected' ? v : 'pending')
  for (const k of Object.keys(raw)) {
    const m = /^(pk|ck)_(\d+)$/.exec(k)
    if (!m) continue
    const i = m[2], product = m[1] === 'pk'
    const target = raw[`${product ? 'p' : 'c'}_${i}`]
    rows.push({
      kind: product ? 'product' : 'chemist', key: raw[k].slice(0, 400),
      label: (product ? `${raw[`pc_${i}`] ?? ''} ${raw[`pn_${i}`] ?? ''}` : raw[`cr_${i}`] ?? '').trim().slice(0, 300),
      target: target && UUID.test(target) ? target : null, decision: dec(raw[`${product ? 'pd' : 'cd'}_${i}`]),
    })
  }
  const { data: existing } = await sb.from('statement_match_decisions').select('kind,key,decision').eq('file_id', fileId).eq('org_id', org.id)
  const locked = new Set((existing ?? []).filter(e => e.decision === 'applied').map(e => `${e.kind}|${e.key}`))
  const todo = rows.filter(r => !locked.has(`${r.kind}|${r.key}`))
  // The bulk buttons act only on the tab they sit in (products or chemists); rows of the other tab keep what the person set.
  for (const r of todo) {
    if (scope !== 'all' && r.kind !== scope) continue
    if (mode === 'accept_all' && r.target) r.decision = 'accepted'   // also turns an earlier Reject back into Accept
    else if (mode === 'reject_all' && r.decision === 'pending') r.decision = 'rejected'
    else if (mode === 'reset') { r.decision = 'pending'; r.target = null }
  }
  // Only rows that carry a decision or a chosen target are stored: an untouched row needs no record.
  const keep = todo.filter(r => r.decision !== 'pending' || r.target)
  if (keep.length) {
    const { error } = await sb.from('statement_match_decisions').upsert(
      keep.map(r => ({ org_id: org.id, file_id: fileId, kind: r.kind, key: r.key, label: r.label, target_id: r.target, decision: r.decision, decided_by: user.id, updated_at: new Date().toISOString() })),
      { onConflict: 'org_id,file_id,kind,key' })
    if (error) back(here, 'error', 'Could not save your decisions: ' + error.message)
  }
  if (mode === 'reset') {
    let q = sb.from('statement_match_decisions').update({ decision: 'pending', target_id: null }).eq('org_id', org.id).eq('file_id', fileId).neq('decision', 'applied')
    if (scope !== 'all') q = q.eq('kind', scope)
    await q
  }
  if (mode !== 'apply') {
    const n = { accepted: keep.filter(r => r.decision === 'accepted').length, rejected: keep.filter(r => r.decision === 'rejected').length }
    back(here, 'ok', mode === 'reset' ? `${scope === 'product' ? 'The product' : scope === 'chemist' ? 'The chemist' : 'All'} decisions were reset. Nothing in your master data changed.` : `Saved as a draft: ${n.accepted} accepted, ${n.rejected} rejected. Nothing in your master data has changed yet. Come back any time, then press “Apply accepted matches”.`)
  }

  // ---- apply the accepted rows
  const accepted = keep.filter(r => r.decision === 'accepted' && r.target)
  if (!accepted.length) back(here, 'error', 'Nothing is accepted yet. Accept some rows first.')
  if (accepted.some(r => r.kind === 'chemist')) { try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(here, 'error', (e as Error).message) } }
  const admin = supabaseAdmin()
  const [{ data: prods }, { data: codes }, { data: als0 }, scoped] = await Promise.all([
    admin.from('products').select('id,code,name,pack,aliases').eq('org_id', org.id).limit(5000),
    admin.from('pharmacy_distributors').select('pharmacy_id,distributor_code').eq('org_id', org.id).eq('distributor_id', file.distributor_id).limit(20000),
    admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id).limit(20000),
    loadScopedAliases(admin, org.id, file.distributor_id),
  ])
  const als = [...(als0 ?? []), ...scoped]
  const { normCode } = await import('@/lib/statements/match')
  const owners = new Map<string, string>()
  for (const c of codes ?? []) if (c.distributor_code) owners.set(normCode(c.distributor_code), c.pharmacy_id)
  const keyOf = (r: Row) => `${r.kind}|${r.key}`
  const plan = planSave({
    products: (prods ?? []).map(p => ({ id: p.id, code: p.code, name: p.name, pack: p.pack, aliases: p.aliases ?? [] })),
    productPicks: accepted.filter(r => r.kind === 'product').map(r => { const [name, ...c] = [r.label]; void c; const idx = r.key.indexOf('|'); return { productId: r.target as string, name: r.key.slice(idx + 1), code: r.key.slice(0, idx), key: keyOf(r) } ; void name }),
    chemistPicks: accepted.filter(r => r.kind === 'chemist').map(r => ({ pharmacyId: r.target as string, raw: r.key, key: keyOf(r) })),
    codeRows: codes ?? [], otherCodeOwners: owners, aliasOwners: new Map((als ?? []).map(a => [a.normalized, a.pharmacy_id])),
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
  if (!failed && plan.appliedKeys.length) {
    for (const k of plan.appliedKeys) {
      const [kind, ...rest] = k.split('|')
      await sb.from('statement_match_decisions').update({ decision: 'applied' }).eq('org_id', org.id).eq('file_id', fileId).eq('kind', kind).eq('key', rest.join('|'))
    }
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.matches_applied', p_entity: 'statement_file', p_entity_id: file.id, p_details: { products: plan.productAliases.length, chemist_codes: plan.codeUpserts.length, chemist_aliases: plan.pharmacyAliases.length, skipped: plan.skipped.length } })
  const bits = [
    plan.productAliases.length ? `${plan.productAliases.length} product(s) learned` : '',
    plan.codeUpserts.length ? `${plan.codeUpserts.length} chemist code(s) saved` : '',
    plan.pharmacyAliases.length ? `${plan.pharmacyAliases.length} chemist name(s) saved` : '',
  ].filter(Boolean).join(', ')
  const note = [plan.skipped.length ? ` Not applied: ${plan.skipped.slice(0, 3).join('; ')}${plan.skipped.length > 3 ? '…' : ''}.` : '', failed ? ` ${failed} change(s) failed.` : ''].join('')
  back(here, failed ? 'error' : 'ok', `${bits || 'Nothing new to apply'}.${note}`)
}

/** Clears the extracted lines, exceptions and review draft of one file so it can be extracted again (the upload stays). */
export async function clearExtraction(slug: string, fileId: string) {
  const path = `/o/${slug}/statements/${fileId}`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('id').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  const r = await resetFiles(supabaseAdmin(), org.id, [fileId], true, user.id)
  if (!r.ok) back(path, 'error', r.message)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.cleared', p_entity: 'statement_file', p_entity_id: fileId, p_details: { lines: r.lines } })
  back(path, 'ok', `Cleared ${r.lines} extracted line(s) and your review draft. Master data (aliases, codes) was not touched. You can extract again.`)
}

/** Deletes the whole uploaded statement: its file, extracted lines, exceptions and review draft. If the import agent brought it in, the agent forgets it too and can fetch it again. Master data is not touched. */
export async function deleteStatement(slug: string, fileId: string) {
  const path = `/o/${slug}/statements/${fileId}`
  const list = `/o/${slug}/statements`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('id,filename,sha256').eq('id', fileId).eq('org_id', org.id).maybeSingle()
  if (!file) back(list, 'error', 'Statement not found.')
  const admin = supabaseAdmin()
  const r = await resetFiles(admin, org.id, [fileId], false, user.id)
  if (!r.ok) back(path, 'error', r.message)
  // The agent's log goes with the statement: the item that brought it in, and every other entry for the very same file ("already had", "nothing was imported", dismissed). Their step-by-step events go with them.
  await admin.from('agent_items').delete().eq('org_id', org.id).eq('statement_file_id', fileId)
  if (file.sha256) await admin.from('agent_items').delete().eq('org_id', org.id).eq('sha256', file.sha256)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.deleted', p_entity: 'statement_file', p_entity_id: fileId, p_details: { filename: file.filename, lines: r.lines } })
  back(list, 'ok', `Deleted “${file.filename}” and its ${r.lines} extracted line(s). Your master data was not touched.`)
}
