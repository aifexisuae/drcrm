'use server'
import { loadScopedAliases } from '@/lib/statements/mappings'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { pageAllWaves } from '@/lib/parallel'
import { buildIndex, matchPharmacy } from '@/lib/statements/match'

const path = (slug: string) => `/o/${slug}/floating`
const chunk = <T,>(a: T[], n: number) => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

/**
 * Re-checks every floating line against the chemist master as it is now. Nothing is guessed:
 * a clear match becomes a normal matched line, an unclear one goes to Exceptions, everything else stays floating.
 * A person presses the button, so no settlement changes without someone choosing it.
 */
export async function recheckFloating(slug: string) {
  const { sb, org } = await loadOrg(slug, path(slug))
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug), 'error', (e as Error).message) }
  const admin = supabaseAdmin()
  type L = { id: string; distributor_id: string; pharmacy_name_raw: string; pharmacy_tax_id_raw: string | null }
  const lines = await pageAllWaves<L>((a, b) => admin.from('statement_lines').select('id,distributor_id,pharmacy_name_raw,pharmacy_tax_id_raw').eq('org_id', org.id).eq('match_status', 'floating').order('id').range(a, b))
  if (!lines.length) back(path(slug), 'ok', 'There are no floating lines to re-check.')
  const [phs, als, dcs, { data: rule }, scopedAll] = await Promise.all([
    pageAllWaves<any>((a, b) => admin.from('chemists').select('id,registered_name,trading_name,tax_id,active,address').eq('org_id', org.id).order('id').range(a, b)),   // eslint-disable-line @typescript-eslint/no-explicit-any
    pageAllWaves<any>((a, b) => admin.from('pharmacy_aliases').select('pharmacy_id,normalized').eq('org_id', org.id).order('id').range(a, b)),   // eslint-disable-line @typescript-eslint/no-explicit-any
    pageAllWaves<any>((a, b) => admin.from('pharmacy_distributors').select('distributor_id,pharmacy_id,distributor_code').eq('org_id', org.id).not('distributor_code', 'is', null).order('pharmacy_id').range(a, b)),   // eslint-disable-line @typescript-eslint/no-explicit-any
    admin.from('rule_versions').select('match_threshold').eq('org_id', org.id).eq('status', 'active').maybeSingle(),
    loadScopedAliases(admin, org.id),
  ])
  // Each distributor is matched with the names confirmed for it, never with another distributor's.
  const idxBy = new Map<string, ReturnType<typeof buildIndex>>()
  const idxFor = (dist: string) => idxBy.get(dist) ?? idxBy.set(dist, buildIndex(phs, [...als, ...scopedAll.filter(a => a.distributor_id === dist)], dcs)).get(dist)!
  const threshold = Number(rule?.match_threshold ?? 85)
  const groups = new Map<string, L[]>()
  for (const l of lines) { const k = `${l.distributor_id}|${l.pharmacy_name_raw}|${l.pharmacy_tax_id_raw ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), l]) }
  let matched = 0, review = 0
  for (const g of groups.values()) {
    const m = matchPharmacy(idxFor(g[0].distributor_id), g[0].pharmacy_name_raw, g[0].pharmacy_tax_id_raw, threshold, null, g[0].distributor_id)
    if (m.status === 'exception' && m.kind === 'unmatched') continue
    for (const part of chunk(g.map(l => l.id), 300)) {
      if (m.status === 'matched') {
        const r = await admin.from('statement_lines').update({ pharmacy_id: m.pharmacyId, match_method: m.method === 'code' ? 'alias' : m.method, match_confidence: m.confidence, match_status: 'matched' }).in('id', part).eq('org_id', org.id).eq('match_status', 'floating')
        if (r.error) back(path(slug), 'error', r.error.message)
        matched += part.length
      } else {
        const r = await admin.from('statement_lines').update({ match_status: 'exception', match_confidence: m.confidence }).in('id', part).eq('org_id', org.id).eq('match_status', 'floating')
        if (r.error) back(path(slug), 'error', r.error.message)
        await admin.from('match_exceptions').insert(part.map(id => ({ org_id: org.id, line_id: id, kind: m.kind, suggested_pharmacy_id: m.suggestedPharmacyId, confidence: m.confidence, detail: m.detail })))
        review += part.length
      }
    }
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'floating.rechecked', p_entity: 'statement_lines', p_entity_id: null, p_details: { checked: lines.length, matched, review } })
  const still = lines.length - matched - review
  back(path(slug), 'ok', matched || review
    ? `${matched} line(s) now match a chemist in the master${review ? `, ${review} need review in Exceptions` : ''}. ${still} stay floating. Matched lines count for a doctor only after you calculate that doctor’s period again.`
    : `Nothing new matched. All ${lines.length} line(s) stay floating until their chemist is added to the master.`)
}

/** One-time clean-up: open "Not matched" exceptions become floating sales. */
export async function floatUnmatched(slug: string) {
  const { sb, org, user } = await loadOrg(slug, path(slug))
  try { await assertPerm(sb, org.id, 'exceptions.resolve') } catch (e) { back(path(slug), 'error', (e as Error).message) }
  const admin = supabaseAdmin()
  const exs = await pageAllWaves<{ id: string; line_id: string }>((a, b) => admin.from('match_exceptions').select('id,line_id').eq('org_id', org.id).eq('status', 'open').eq('kind', 'unmatched').not('line_id', 'is', null).order('id').range(a, b))
  if (!exs.length) back(path(slug), 'ok', 'No open “Not matched” exceptions to move.')
  let n = 0
  for (const part of chunk(exs, 300)) {
    const l = await admin.from('statement_lines').update({ match_status: 'floating', pharmacy_id: null, match_method: null }, { count: 'exact' }).in('id', part.map(e => e.line_id)).eq('org_id', org.id).eq('match_status', 'exception')
    if (l.error) back(path(slug), 'error', l.error.message)
    await admin.from('match_exceptions').update({ status: 'resolved', resolution: 'Moved to floating sales', resolved_by: user.id, resolved_at: new Date().toISOString() }).in('id', part.map(e => e.id)).eq('org_id', org.id)
    n += l.count ?? 0
  }
  await sb.rpc('log_event', { p_org: org.id, p_action: 'floating.moved_from_exceptions', p_entity: 'statement_lines', p_entity_id: null, p_details: { count: n } })
  back(path(slug), 'ok', `${n} line(s) moved from Exceptions to floating sales.`)
}
