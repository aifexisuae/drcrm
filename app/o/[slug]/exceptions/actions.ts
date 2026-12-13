'use server'
import { z } from 'zod'
import { after } from 'next/server'
import { refreshStatementStatuses } from '@/lib/statements/status'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { fields, friendly, normalizeName } from '@/lib/forms'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { supabaseStore } from '@/lib/agents/store'
import { runCase } from '@/lib/agents/runner'
import { aiDecide } from '@/lib/agents/decide'
import { bootAgents } from '@/lib/agents/boot'
import { pinFromSource, mappingKey } from '@/lib/agents/chemist/pure'
import { supabaseData } from '@/lib/agents/chemist/data'

/** The exceptions page; keeps the statement filter (hidden field "file") so you stay inside one statement after each action. */
const path = (slug: string, fd?: FormData) => { const f = String(fd?.get('file') ?? ''); return `/o/${slug}/exceptions` + (/^[0-9a-f-]{36}$/i.test(f) ? `?file=${f}` : '') }
const Id = z.string().uuid()

/** Assign the line to a chemist. Optionally remember the name as an alias and apply it to other waiting lines with the same name. */
export async function assignException(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const raw = fields(fd)
  const p = z.object({ id: Id, pharmacy_id: Id }).safeParse(raw)
  if (!p.success) back(path(slug, fd), 'error', 'Choose the chemist this line belongs to.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  const { data: ex } = await sb.from('match_exceptions').select('id,line_id,status').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()
  if (!ex || ex.status !== 'open') back(path(slug, fd), 'error', 'That exception is already resolved or not found.')
  if (!ex.line_id) back(path(slug, fd), 'error', 'This item has no line to assign. Use Acknowledge.')
  const { data: ph } = await sb.from('pharmacies').select('id,code,registered_name,active').eq('id', p.data.pharmacy_id).eq('org_id', org.id).maybeSingle()
  if (!ph || !ph.active) back(path(slug, fd), 'error', 'Choose an active chemist.')
  const { data: line } = await sb.from('statement_lines').select('id,pharmacy_name_raw').eq('id', ex.line_id).eq('org_id', org.id).maybeSingle()
  if (!line) back(path(slug, fd), 'error', 'The statement line was not found.')

  const apply = async (lineId: string, exId: string) => {
    const l = await sb.from('statement_lines').update({ pharmacy_id: ph.id, match_method: 'manual', match_status: 'matched', match_confidence: null }, { count: 'exact' }).eq('id', lineId).eq('org_id', org.id)
    if (l.error || !l.count) return friendly(l.error?.message ?? 'not permitted')
    const e = await sb.from('match_exceptions').update({ status: 'resolved', resolution: `Mapped to ${ph.code} ${ph.registered_name}`, resolved_by: user.id, resolved_at: new Date().toISOString() }).eq('id', exId).eq('org_id', org.id)
    return e.error ? friendly(e.error.message) : null
  }
  const err = await apply(line.id, ex.id)
  if (err) back(path(slug, fd), 'error', err)

  let extra = ''
  if (raw.save_alias === 'on') {
    const norm = normalizeName(line.pharmacy_name_raw)
    if (norm.length >= 2) {
      const a = await sb.from('pharmacy_aliases').insert({ org_id: org.id, pharmacy_id: ph.id, alias: line.pharmacy_name_raw, normalized: norm })
      if (a.error && !a.error.message.includes('duplicate')) back(path(slug, fd), 'error', 'Assigned, but the alias could not be saved: ' + friendly(a.error.message))
      // Other waiting lines with the same name get the same answer.
      const { data: open } = await sb.from('match_exceptions').select('id,line_id').eq('org_id', org.id).eq('status', 'open').not('line_id', 'is', null).limit(5000)
      const ids = (open ?? []).map(o => o.line_id as string)
      const same: { id: string; ex: string }[] = []
      for (let i = 0; i < ids.length; i += 400) {
        const { data: ls } = await sb.from('statement_lines').select('id,pharmacy_name_raw').eq('org_id', org.id).in('id', ids.slice(i, i + 400))
        for (const l of ls ?? []) if (l.id !== line.id && normalizeName(l.pharmacy_name_raw) === norm) same.push({ id: l.id, ex: open!.find(o => o.line_id === l.id)!.id })
      }
      let n = 0
      for (const s of same) if (!(await apply(s.id, s.ex))) n++
      extra = n ? ` The same name on ${n} other line(s) was assigned too.` : ''
    }
  }
  // Remember it for THIS distributor (and PIN, when the source showed one) with the evidence, so the AI agent can reuse it later. Never blocks the assignment.
  if (raw.save_alias === 'on') {
    try {
      const { data: ln } = await sb.from('statement_lines').select('id,distributor_id,file_id,invoice_ref,pharmacy_name_raw').eq('id', line.id).eq('org_id', org.id).maybeSingle()
      if (ln) {
        const admin = supabaseAdmin(), d = supabaseData(admin)
        const texts = await d.sourceTexts(org.id, ln.id)
        const key = mappingKey(ln.pharmacy_name_raw)
        if (key.length >= 2) await d.decide(org.id, { distributorId: ln.distributor_id, rawNorm: key, pin: pinFromSource(ln.pharmacy_name_raw, texts), pharmacyId: ph.id, status: 'approved', evidence: { line_id: ln.id, file_id: ln.file_id, invoice: ln.invoice_ref, printed: ln.pharmacy_name_raw, by: 'reviewer' }, caseId: null, userId: user.id })
      }
    } catch { /* the assignment already succeeded */ }
  }
  after(() => refreshStatementStatuses(org.id))   // a statement whose exceptions are all cleared stops saying "needs review"
  back(path(slug, fd), 'ok', `Assigned to ${ph.registered_name}.${raw.save_alias === 'on' ? ' Name saved as an alias.' : ''}${extra}`)
}

/** A similar-name group the person says is not in the master: its lines become floating sales (reporting only) and their review items are closed. Nothing is saved as an alias. */
export async function floatSimilar(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const ids = [...new Set(fd.getAll('ids').map(String))].filter(i => Id.safeParse(i).success)
  if (!ids.length) back(path(slug, fd), 'error', 'Nothing to update.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  let done = 0
  for (let i = 0; i < ids.length; i += 200) {
    const { data: exs } = await sb.from('match_exceptions').select('id,line_id').eq('org_id', org.id).eq('status', 'open').in('id', ids.slice(i, i + 200))
    const ok = (exs ?? []).filter(e => e.line_id)
    if (!ok.length) continue
    const l = await sb.from('statement_lines').update({ match_status: 'floating', pharmacy_id: null, match_method: null, match_confidence: null }, { count: 'exact' }).in('id', ok.map(e => e.line_id as string)).eq('org_id', org.id).eq('match_status', 'exception')
    if (l.error) back(path(slug, fd), 'error', friendly(l.error.message))
    const e = await sb.from('match_exceptions').update({ status: 'resolved', resolution: 'Not in the chemist master (kept as a floating sale)', resolved_by: user.id, resolved_at: new Date().toISOString() }).in('id', ok.map(x => x.id)).eq('org_id', org.id)
    if (e.error) back(path(slug, fd), 'error', friendly(e.error.message))
    done += l.count ?? 0
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'exception.similar_not_in_master', p_entity: 'match_exception', p_entity_id: null, p_details: { lines: done } })
  after(() => refreshStatementStatuses(org.id))
  back(path(slug, fd), 'ok', `${done} line(s) kept as floating sales: the chemist is not in your master.`)
}

/** Keep the line out of every calculation. A reason is mandatory. */
export async function excludeException(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const p = z.object({ id: Id, reason: z.string().min(5).max(300) }).safeParse(fields(fd))
  if (!p.success) back(path(slug, fd), 'error', 'Give a reason of at least 5 characters for excluding a line.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  const { data: ex } = await sb.from('match_exceptions').select('id,line_id,status').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()
  if (!ex || ex.status !== 'open' || !ex.line_id) back(path(slug, fd), 'error', 'That exception is already resolved, has no line, or was not found.')
  const l = await sb.from('statement_lines').update({ match_status: 'excluded', pharmacy_id: null, match_method: null }, { count: 'exact' }).eq('id', ex.line_id).eq('org_id', org.id)
  if (l.error || !l.count) back(path(slug, fd), 'error', friendly(l.error?.message ?? 'Not permitted.'))
  await sb.from('match_exceptions').update({ status: 'resolved', resolution: `Excluded: ${p.data.reason}`, resolved_by: user.id, resolved_at: new Date().toISOString() }).eq('id', ex.id).eq('org_id', org.id)
  after(() => refreshStatementStatuses(org.id))   // a statement whose exceptions are all cleared stops saying "needs review"
  back(path(slug, fd), 'ok', 'Line excluded from calculations.')
}

/** For duplicate / conflict notices that have no line attached. */
export async function acknowledgeException(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const p = z.object({ id: Id, note: z.string().max(300).optional() }).safeParse(fields(fd))
  if (!p.success) back(path(slug, fd), 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  const { error, count } = await sb.from('match_exceptions').update({ status: 'resolved', resolution: p.data.note ? `Acknowledged: ${p.data.note}` : 'Acknowledged', resolved_by: user.id, resolved_at: new Date().toISOString() }, { count: 'exact' })
    .eq('id', p.data.id).eq('org_id', org.id).eq('status', 'open').is('line_id', null)
  if (error) back(path(slug, fd), 'error', friendly(error.message))
  if (!count) back(path(slug, fd), 'error', 'Not permitted, already resolved, or it has a line to assign.')
  after(() => refreshStatementStatuses(org.id))   // a statement whose exceptions are all cleared stops saying "needs review"
  back(path(slug, fd), 'ok', 'Acknowledged.')
}

/** Exclude many lines at once, with one reason. Only open exceptions that have a line are touched. */
export async function bulkExclude(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const ids = [...new Set(fd.getAll('ids').map(String))].filter(i => Id.safeParse(i).success)
  const reason = String(fd.get('reason') ?? '').trim()
  if (!ids.length) back(path(slug, fd), 'error', 'Tick at least one exception first.')
  if (reason.length < 5 || reason.length > 300) back(path(slug, fd), 'error', 'Give a reason of at least 5 characters for excluding the lines.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  let done = 0, skipped = 0
  for (let i = 0; i < ids.length; i += 200) {
    const { data: exs } = await sb.from('match_exceptions').select('id,line_id,status').eq('org_id', org.id).eq('status', 'open').in('id', ids.slice(i, i + 200))
    const ok = (exs ?? []).filter(e => e.line_id)
    skipped += ids.slice(i, i + 200).length - ok.length
    if (!ok.length) continue
    const l = await sb.from('statement_lines').update({ match_status: 'excluded', pharmacy_id: null, match_method: null }, { count: 'exact' }).in('id', ok.map(e => e.line_id as string)).eq('org_id', org.id)
    if (l.error) back(path(slug, fd), 'error', friendly(l.error.message))
    const e = await sb.from('match_exceptions').update({ status: 'resolved', resolution: `Excluded: ${reason}`, resolved_by: user.id, resolved_at: new Date().toISOString() }).in('id', ok.map(x => x.id)).eq('org_id', org.id)
    if (e.error) back(path(slug, fd), 'error', friendly(e.error.message))
    done += l.count ?? 0
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'exception.bulk_excluded', p_entity: 'match_exception', p_entity_id: null, p_details: { count: done, reason } })
  after(() => refreshStatementStatuses(org.id))   // a statement whose exceptions are all cleared stops saying "needs review"
  back(path(slug, fd), 'ok', `${done} line(s) excluded from calculations.${skipped ? ` ${skipped} were already resolved or had no line, and were left alone.` : ''}`)
}


/** Ask the Chemist Exception agent to look at one line. It proposes, asks or reuses an approved mapping; it never applies a new guess. */
export async function investigateException(slug: string, fd: FormData) {
  const { sb, org, user } = await loadOrg(slug, path(slug, fd))
  const p = z.object({ id: Id }).safeParse(fields(fd))
  if (!p.success) back(path(slug, fd), 'error', 'Invalid input.')
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug, fd), 'error', (e as Error).message) }
  const { data: ex } = await sb.from('match_exceptions').select('id,line_id,status').eq('id', p.data.id).eq('org_id', org.id).maybeSingle()
  if (!ex || ex.status !== 'open' || !ex.line_id) back(path(slug, fd), 'error', 'That exception is already resolved or has no line to investigate.')
  bootAgents()
  const admin = supabaseAdmin()
  const { data: opened, error } = await admin.rpc('agent_open_case', { p_org: org.id, p_agent: 'chemist_exception', p_subject_type: 'statement_line', p_subject_id: ex.line_id, p_goal: 'Resolve this sale to the right chemist outlet, or get the one identifier needed to decide.', p_key: `line:${ex.line_id}`, p_user: user.id })
  if (error) back(path(slug, fd), 'error', friendly(error.message))
  if (!opened) back(path(slug, fd), 'error', 'The Chemist Exception agent is switched off. An administrator can switch it on under AI agents.')
  try {
    await runCase({ store: supabaseStore(admin), db: admin, decideFor: c => aiDecide(c.org_id, c.opened_by), link: () => `/o/${slug}/exceptions` }, (opened as { id: string }).id)
  } catch { /* the case keeps its state and the scheduler will pick it up */ }
  back(path(slug, fd), 'ok', 'The agent looked at this line. Its finding is shown on the card.')
}
