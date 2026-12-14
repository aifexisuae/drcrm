'use server'
import { z } from 'zod'
import { after } from 'next/server'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { friendly } from '@/lib/forms'
import { KIND, MAX_BATCH, isKind, type Kind, type Params } from '@/lib/cleanup/config'
import { findMatches } from '@/lib/cleanup/query'
import { refreshStatementStatuses } from '@/lib/statements/status'

const Id = z.string().uuid()
const FILTER_KEYS = ['q', 'loc', 'status', 'distributor', 'usage', 'territory', 'specialty', 'country']

/** The screen the person was on, with its filters, so each action returns to the same list. */
function here(slug: string, kind: Kind, fd: FormData) {
  const u = new URLSearchParams({ kind })
  for (const k of FILTER_KEYS) { const v = String(fd.get('f_' + k) ?? ''); if (v) u.set(k, v) }
  return `/o/${slug}/cleanup?${u.toString()}`
}
const filtersOf = (fd: FormData): Params => Object.fromEntries(FILTER_KEYS.map(k => [k, String(fd.get('f_' + k) ?? '')]))

async function chosenIds(slug: string, kind: Kind, fd: FormData, ctx: Awaited<ReturnType<typeof loadOrg>>, path: string, deletableOnly: boolean): Promise<string[]> {
  if (fd.get('mode') === 'all') {
    // "All that match the filters": worked out again here, on the server, never trusted from the browser.
    const { rows } = await findMatches(ctx.sb, ctx.org.id, kind, filtersOf(fd))
    const ids = rows.filter(r => !deletableOnly || !r.blocked).map(r => r.id)
    if (ids.length > MAX_BATCH) back(path, 'error', `${ids.length} records match. Delete at most ${MAX_BATCH} at a time: narrow the filters or run it again after this batch.`)
    return ids
  }
  const ids = [...new Set(fd.getAll('ids').map(String))].filter(i => Id.safeParse(i).success)
  if (ids.length > MAX_BATCH) back(path, 'error', `Select at most ${MAX_BATCH} records at a time.`)
  return ids
}

export async function deleteRecords(slug: string, fd: FormData) {
  const kind = String(fd.get('kind'))
  if (!isKind(kind)) back(`/o/${slug}/cleanup`, 'error', 'Unknown record type.')
  const path = here(slug, kind, fd)
  const ctx = await loadOrg(slug, path)
  try { await assertPerm(ctx.sb, ctx.org.id, KIND[kind].perm) } catch (e) { back(path, 'error', (e as Error).message) }
  if (String(fd.get('confirm') ?? '').trim() !== 'DELETE') back(path, 'error', 'Type DELETE to confirm.')
  const ids = await chosenIds(slug, kind, fd, ctx, path, true)
  if (!ids.length) back(path, 'error', 'Nothing selected.')
  const { data, error } = await ctx.sb.rpc('cleanup_delete', { p_org: ctx.org.id, p_kind: kind, p_ids: ids })
  if (error) back(path, 'error', friendly(error.message))
  const r = (Array.isArray(data) ? data[0] : data) as { deleted: number; skipped: number } | null
  const deleted = Number(r?.deleted ?? 0), skipped = Number(r?.skipped ?? 0)
  await ctx.sb.rpc('log_event', { p_org: ctx.org.id, p_action: 'cleanup.deleted', p_entity: KIND[kind].table, p_entity_id: null, p_details: { kind, deleted, skipped, filters: filtersOf(fd) } })
  after(() => refreshStatementStatuses(ctx.org.id))
  back(path, 'ok', `Deleted ${deleted} ${KIND[kind].one}${deleted === 1 ? '' : 's'}.${skipped ? ` ${skipped} skipped because they are in use. Deactivate those instead.` : ''}`)
}

export async function deactivateRecords(slug: string, fd: FormData) {
  const kind = String(fd.get('kind'))
  if (!isKind(kind)) back(`/o/${slug}/cleanup`, 'error', 'Unknown record type.')
  const path = here(slug, kind, fd)
  const ctx = await loadOrg(slug, path)
  try { await assertPerm(ctx.sb, ctx.org.id, KIND[kind].perm) } catch (e) { back(path, 'error', (e as Error).message) }
  const ids = await chosenIds(slug, kind, fd, ctx, path, false)
  if (!ids.length) back(path, 'error', 'Nothing selected.')
  let n = 0
  for (let i = 0; i < ids.length; i += 200) {
    const r = await ctx.sb.from(KIND[kind].table).update({ active: false }, { count: 'exact' }).eq('org_id', ctx.org.id).in('id', ids.slice(i, i + 200))
    if (r.error) back(path, 'error', friendly(r.error.message))
    n += r.count ?? 0
  }
  await ctx.sb.rpc('log_event', { p_org: ctx.org.id, p_action: 'cleanup.deactivated', p_entity: KIND[kind].table, p_entity_id: null, p_details: { kind, count: n } })
  back(path, 'ok', `Deactivated ${n} ${KIND[kind].one}${n === 1 ? '' : 's'}. They stay in history but no longer appear in pickers.`)
}
