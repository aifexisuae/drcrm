'use server'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { BUCKET, readPdfFile } from '@/lib/statements/pipeline'
import { kindOf } from '@/lib/statements/read'
import { pdfToRuns, pdfToText } from '@/lib/statements/pdf-read'
import { draftFromForm, testDraft } from '@/lib/statements/layout-form'

const here = (slug: string, id: string) => `/o/${slug}/statements/${id}/layout`
export const encodeDraft = (d: unknown) => Buffer.from(JSON.stringify(d)).toString('base64url')

/** Keeps the person's choices and shows the result of running them on this PDF. Nothing is saved. */
export async function testLayout(slug: string, id: string, fd: FormData) {
  const { sb, org } = await loadOrg(slug, here(slug, id))
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(here(slug, id), 'error', (e as Error).message) }
  redirect(`${here(slug, id)}?d=${encodeDraft(draftFromForm(fields(fd)))}`)
}

/** Saves the layout for this distributor (only if it proves itself on this PDF), then reads the PDF with it. */
export async function saveLayout(slug: string, id: string, fd: FormData) {
  const path = here(slug, id)
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'statements.upload') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: file } = await sb.from('statement_files').select('*').eq('id', id).eq('org_id', org.id).maybeSingle()
  if (!file) back(path, 'error', 'File not found.')
  if (kindOf(file.filename) !== 'pdf') back(`/o/${slug}/statements/${id}`, 'error', 'This statement has already been turned into rows.')
  const draft = draftFromForm(fields(fd))
  const admin = supabaseAdmin()
  const dl = await admin.storage.from(BUCKET).download(file.storage_path)
  if (dl.error || !dl.data) back(path, 'error', 'Could not read the stored file.')
  const buf = Buffer.from(await dl.data.arrayBuffer())
  let tested: ReturnType<typeof testDraft>
  try { tested = testDraft(await pdfToRuns(buf), draft, await pdfToText(buf)) } catch { back(path, 'error', 'The PDF could not be opened.') }
  const qs = `?d=${encodeDraft(draft)}`
  if (!tested!.ok) redirect(`${path}${qs}&error=${encodeURIComponent('Not saved: ' + tested!.reason)}`)
  if (!tested!.detectOk) redirect(`${path}${qs}&error=${encodeURIComponent('Not saved: the “recognise this report” patterns do not match this PDF, so next month’s file would not find this layout. Edit them and test again.')}`)
  const profile = tested!.profile
  const { data: same } = await admin.from('statement_layouts').select('id').eq('org_id', org.id).eq('distributor_id', file.distributor_id).eq('status', 'active').eq('name', profile.name).maybeSingle()
  const { error } = same
    ? await admin.from('statement_layouts').update({ profile, origin: 'manual', last_proof: 'both' }).eq('org_id', org.id).eq('id', same.id)
    : await admin.from('statement_layouts').insert({ org_id: org.id, distributor_id: file.distributor_id, name: profile.name, profile, origin: 'manual', last_proof: 'both' })
  if (error) back(path, 'error', friendly(error.message))
  await sb.rpc('log_event', { p_org: org.id, p_action: 'statement.layout_saved', p_entity: 'statement_file', p_entity_id: file.id, p_details: { name: profile.name, lines: tested!.result.rows.length } })
  const r = await readPdfFile({ admin, db: sb, org: org as { id: string; reporting_currency: string }, userId: user.id, file, ai: { allowed: false, denied: '' } })
  if (!r.ok) redirect(`${path}${qs}&error=${encodeURIComponent('The layout was saved, but reading the PDF with it failed: ' + r.error)}`)
  back(`/o/${slug}/statements/${id}`, 'ok', `Layout saved for this distributor. ${r.message} Next month’s PDF in this layout will be read automatically.`)
}
