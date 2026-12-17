'use server'
import { flushSoon } from '@/lib/notify-outbox'
import { z } from 'zod'
import { chunk, mapPool, pageAllWaves } from '@/lib/parallel'
import { approveStep, approveMany, loadSettings, maySelfApprove, waitingMessage } from '@/lib/workflow'
import { redirect } from 'next/navigation'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly } from '@/lib/forms'
import { storeEvidence } from '@/lib/evidence'
import { supabaseAdmin } from '@/lib/supabase/admin'

const Date_ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** A commitment has no dates of its own: it is a percentage per doctor that stays until changed. The database still stores a start date, so every version carries this fixed early one. The history is kept by the version number, who proposed and approved it, and when. */
const SINCE_ALWAYS = '2000-01-01'
const Propose = z.object({
  doctor_id: z.string().uuid().optional(),
  percentage: z.coerce.number().gt(0).lte(100),
  note: z.string().max(400).optional(),
})

type Cur = { id: string; doctor_id: string; start_date: string }
/** A version has just become approved: mark the earlier approved versions of that doctor as replaced. */
async function supersedeOlder(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], orgId: string, cur: Cur) {
  const { data: older } = await sb.from('commitments').select('id,start_date,end_date').eq('org_id', orgId).eq('doctor_id', cur.doctor_id).eq('status', 'approved').neq('id', cur.id)
  const dayBefore = new Date(new Date(cur.start_date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10)
  for (const o of older ?? []) {
    const patch: Record<string, string> = { status: 'superseded' }
    if (dayBefore >= o.start_date && (!o.end_date || o.end_date > dayBefore)) patch.end_date = dayBefore
    await sb.from('commitments').update(patch).eq('id', o.id).eq('org_id', orgId)
  }
}

export async function proposeCommitment(slug: string, fd: FormData) {
  flushSoon()
  const path = `/o/${slug}/commitments`
  const { sb, org } = await loadOrg(slug, path)
  const p = Propose.safeParse(fields(fd))
  if (!p.success) back(path, 'error', 'Enter a percentage between 0 and 100.')
  try { await assertPerm(sb, org.id, 'commitments.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (!p.data.doctor_id && fd.get('all') !== 'yes') back(path, 'error', 'Choose a doctor first.')
  const here = p.data.doctor_id ? `${path}?doctor=${p.data.doctor_id}` : path
  if (p.data.doctor_id) {
    // One doctor: refuse a no-change and a second change while one is still waiting for approval.
    const { data: vs } = await sb.from('commitments').select('percentage,status,version').eq('org_id', org.id).eq('doctor_id', p.data.doctor_id).order('version', { ascending: false }).limit(5)
    if (vs?.some(v => v.status === 'pending')) back(here, 'error', 'A change for this doctor is already waiting for approval. Approve or withdraw it first.')
    const cur = vs?.find(v => v.status === 'approved')
    if (cur && Number(cur.percentage) === p.data.percentage) back(here, 'error', `${p.data.percentage}% is already the current percentage.`)
  }
  // Doctor left blank (only when asked for explicitly) = every active doctor you can see.
  let targets: { id: string; code: string }[]
  if (p.data.doctor_id) targets = [{ id: p.data.doctor_id, code: '' }]
  else {
    targets = await pageAllWaves<{ id: string; code: string }>((a, b) => sb.from('doctors').select('id,code').eq('org_id', org.id).eq('active', true).order('code').order('id').range(a, b))
    if (!targets.length) back(path, 'error', 'There are no active doctors.')
  }
  // Optional supporting document (signed agreement, approval email). Stored privately and opened through a short-lived link; one copy is shared when proposing for everyone.
  let document_path: string | null = null
  const file = fd.get('document')
  if (file instanceof File && file.size > 0) {
    try { document_path = await storeEvidence(org.id, `commitment/${p.data.doctor_id ?? 'all'}`, file) } catch (e) { back(path, 'error', (e as Error).message) }
  }
  let made = 0, lastVersion = 0
  const failed: string[] = []
  // Latest version per doctor, read a hundred doctors at a time instead of one request each.
  const latest = new Map<string, number>()
  await mapPool(chunk(targets, 100), 4, async part => {
    const { data } = await sb.from('commitments').select('doctor_id,version').eq('org_id', org.id).in('doctor_id', part.map(t => t.id))
    for (const r of data ?? []) latest.set(r.doctor_id, Math.max(latest.get(r.doctor_id) ?? 0, r.version))
  })
  const mk = (t: { id: string }) => ({
    org_id: org.id, doctor_id: t.id, percentage: p.data.percentage, start_date: SINCE_ALWAYS,
    end_date: null, version: (latest.get(t.id) ?? 0) + 1,   // open-ended: stays in force until a newer version replaces it
    note: p.data.note ?? null, document_path,
  })
  await mapPool(chunk(targets, 200), 4, async part => {
    const { error } = await sb.from('commitments').insert(part.map(mk))
    if (!error) { made += part.length; lastVersion = (latest.get(part[part.length - 1].id) ?? 0) + 1; return }
    // One bad row should not sink the batch: retry this batch row by row so each failure is named.
    for (const t of part) {
      const r = await sb.from('commitments').insert(mk(t))
      if (r.error) { if (p.data.doctor_id) back(here, 'error', friendly(r.error.message)); failed.push(`${t.code}: ${friendly(r.error.message)}`) }
      else { made++; lastVersion = (latest.get(t.id) ?? 0) + 1 }
    }
  })
  if (p.data.doctor_id) {
    // Approval switched off for commitments in Workflow settings: the new version takes effect straight away, with nothing left to approve.
    if (!(await loadSettings(sb, org.id)).commitment.enabled) {
      const { data: mine } = await sb.from('commitments').select('id,doctor_id,start_date').eq('org_id', org.id).eq('doctor_id', p.data.doctor_id).eq('status', 'pending').order('version', { ascending: false }).limit(1).maybeSingle()
      if (mine) {
        const { error } = await sb.from('commitments').update({ status: 'approved' }).eq('id', mine.id).eq('org_id', org.id).eq('status', 'pending')
        if (error) back(here, 'error', `Version ${lastVersion} was saved but could not take effect: ${friendly(error.message)}`)
        await supersedeOlder(sb, org.id, mine)
        back(here, 'ok', `Version ${lastVersion} saved and in force. Approval is switched off for commitments in Workflow settings.`)
      }
    }
    back(here, 'ok', `Version ${lastVersion} proposed. It takes effect once it has been approved.`)
  }
  back(path, made ? 'ok' : 'error', `${made} commitment${made === 1 ? '' : 's'} proposed for all active doctors.${failed.length ? ` ${failed.length} failed, ${failed.slice(0, 3).join('; ')}` : ' A second person with approval rights must approve them.'}`)
}

export async function approveCommitment(slug: string, fd: FormData) {
  const dq = String(fd.get('doctor') ?? '')
  const path = fd.get('from') === 'inbox' ? `/o/${slug}/inbox` : `/o/${slug}/commitments${/^[0-9a-f-]{36}$/i.test(dq) ? `?doctor=${dq}` : ''}`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'commitments.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const { data: cur } = await sb.from('commitments').select('id,doctor_id,start_date,version,status').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!cur || cur.status !== 'pending') back(path, 'error', 'Not found or already decided.')
  try {
    const r = await approveStep(sb, org.id, 'commitment', cur.id)
    if (!r.done) back(path, 'ok', waitingMessage(r))
  } catch (e) { back(path, 'error', (e as Error).message) }
  const { error } = await sb.from('commitments').update({ status: 'approved' }).eq('id', cur.id).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message, { 'check constraint': 'You proposed this commitment, so someone else must approve it.' }))
  await supersedeOlder(sb, org.id, cur)
  back(path, 'ok', 'Commitment approved. Earlier versions for this doctor are now superseded.')
}

export async function withdrawCommitment(slug: string, fd: FormData) {
  const dq = String(fd.get('doctor') ?? '')
  const path = `/o/${slug}/commitments${/^[0-9a-f-]{36}$/i.test(dq) ? `?doctor=${dq}` : ''}`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('commitments').update({ status: 'superseded' }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id).eq('status', 'pending')
  if (error) back(path, 'error', friendly(error.message))
  if (!count) back(path, 'error', 'Not permitted, already decided, or not found.')
  back(path, 'ok', 'Proposal withdrawn.')
}

export async function openCommitmentDocument(slug: string, fd: FormData) {
  const path = `/o/${slug}/commitments`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(fd.get('id'))
  if (!id.success) back(path, 'error', 'Invalid input.')
  // Reading the row through the user's own session applies the same doctor-scope rules as the commitment itself.
  const { data: c } = await sb.from('commitments').select('id,document_path').eq('id', id.data).eq('org_id', org.id).maybeSingle()
  if (!c?.document_path) back(path, 'error', 'No document attached.')
  const { data, error } = await supabaseAdmin().storage.from('statements').createSignedUrl(c.document_path, 60, { download: true })
  if (error || !data) back(path, 'error', 'Could not open the file.')
  await sb.rpc('log_event', { p_org: org.id, p_action: 'download', p_entity: 'commitments', p_entity_id: c.id, p_details: { kind: 'document' } })
  redirect(data.signedUrl)
}

/** Approves pending commitments that someone else proposed, using the same rules as approving one at a time. Works in a time-boxed batch: press again to continue. */
export async function approveAllCommitments(slug: string) {
  flushSoon()
  const path = `/o/${slug}/commitments`
  const { sb, org, user } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'commitments.approve') } catch (e) { back(path, 'error', (e as Error).message) }
  const t0 = Date.now()
  const page = async <T,>(q: (a: number, b: number) => PromiseLike<{ data: T[] | null }>): Promise<T[]> => {
    const out: T[] = []
    for (let n = 0; ; n += 1000) { const { data } = await q(n, n + 999); out.push(...(data ?? [])); if (!data || data.length < 1000) break }
    return out
  }
  type Row = { id: string; doctor_id: string; start_date: string; end_date?: string | null; version?: number }
  const rule = (await loadSettings(sb, org.id)).commitment
  let pend = await page<Row & { created_by: string | null }>((a, b) => sb.from('commitments').select('id,doctor_id,start_date,version,created_by').eq('org_id', org.id).eq('status', 'pending').order('doctor_id').order('version').range(a, b))
  if (!maySelfApprove(rule)) pend = pend.filter(r => r.created_by !== user.id)
  if (!pend.length) back(path, 'error', 'Nothing to approve: no pending commitments proposed by someone else.')
  let waiting = 0
  if (rule.enabled && rule.approvals_required > 1) {
    // Record this person's approval on each; only those that now have every approval needed are approved below.
    try {
      const ready = await approveMany(sb, org.id, 'commitment', pend.map(r => r.id))
      waiting = pend.length - ready.size
      pend = pend.filter(r => ready.has(r.id))
    } catch (e) { back(path, 'error', (e as Error).message) }
    if (!pend.length) back(path, 'ok', `Your approval is recorded on ${waiting} commitment${waiting === 1 ? '' : 's'}. They need ${rule.approvals_required} approvals in total.`)
  }
  // One query for every earlier approved version, instead of one per commitment.
  const older = new Map<string, Row[]>()
  for (const o of await page<Row>((a, b) => sb.from('commitments').select('id,doctor_id,start_date,end_date').eq('org_id', org.id).eq('status', 'approved').order('id').range(a, b))) {
    const l = older.get(o.doctor_id) ?? []; l.push(o); older.set(o.doctor_id, l)
  }
  // Different doctors are independent; the versions of one doctor go in order.
  const byDoctor = new Map<string, Row[]>()
  for (const c of pend) { const l = byDoctor.get(c.doctor_id) ?? []; l.push(c); byDoctor.set(c.doctor_id, l) }
  const queue = [...byDoctor.values()]
  let ok = 0, failed = 0, left = 0
  const one = async (cur: Row) => {
    const { error } = await sb.from('commitments').update({ status: 'approved' }).eq('id', cur.id).eq('org_id', org.id).eq('status', 'pending')
    if (error) { failed++; return }
    ok++
    const dayBefore = new Date(new Date(cur.start_date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10)
    for (const o of older.get(cur.doctor_id) ?? []) {
      if (o.id === cur.id) continue
      const patch: Record<string, string> = { status: 'superseded' }
      if (dayBefore >= o.start_date && (!o.end_date || o.end_date > dayBefore)) patch.end_date = dayBefore
      await sb.from('commitments').update(patch).eq('id', o.id).eq('org_id', org.id)
    }
    older.set(cur.doctor_id, [{ id: cur.id, doctor_id: cur.doctor_id, start_date: cur.start_date }])
  }
  const worker = async () => {
    for (let g = queue.shift(); g; g = queue.shift()) {
      if (Date.now() - t0 > 40000) { left += g.length; continue }
      for (const cur of g) await one(cur)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  const msg = `${ok} commitment${ok === 1 ? '' : 's'} approved.${waiting ? ` Your approval is recorded on ${waiting} more that still need further approvals.` : ''}${failed ? ` ${failed} could not be approved.` : ''}${left ? ` ${left} still waiting: press “Approve all” again to continue.` : ''}`
  back(path, failed && !ok ? 'error' : 'ok', msg)
}
