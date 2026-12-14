import type { SupabaseClient } from '@supabase/supabase-js'
import { CANDIDATE_CAP, KIND, isBlocked, term, usedByText, type Kind, type Params, type Row, type Usage } from './config'
import { chunk, pageAllWaves } from '@/lib/parallel'

type Rec = Record<string, any>   // eslint-disable-line @typescript-eslint/no-explicit-any

const COLS: Record<Kind, string> = {
  chemist: 'id,code,registered_name,trading_name,address,city,country,active',
  doctor: 'id,code,name,specialty,territory,hq,mr_name,country,active',
  distributor: 'id,name,country,active',
}
export const HEADERS: Record<Kind, string[]> = {
  chemist: ['Code', 'Name', 'Location', 'Status'],
  doctor: ['Code', 'Name', 'Territory / HQ', 'Status'],
  distributor: ['Name', 'Country', 'Status'],
}

/** Which records match the filters, before the usage filter. Never more than CANDIDATE_CAP. */
async function candidates(sb: SupabaseClient, orgId: string, kind: Kind, p: Params): Promise<{ rows: Rec[]; capped: boolean }> {
  const t = KIND[kind].table
  let ids: string[] | null = null
  if (kind === 'chemist' && p.distributor) {
    const { data } = await sb.from('pharmacy_distributors').select('pharmacy_id').eq('org_id', orgId).eq('distributor_id', p.distributor).limit(50000)
    ids = (data ?? []).map(r => r.pharmacy_id as string)
    if (!ids.length) return { rows: [], capped: false }
  }
  const rows = await pageAllWaves<Rec>((a, b) => {
    let q = sb.from(t).select(COLS[kind]).eq('org_id', orgId)
    const s = term(p.q)
    if (s) for (const w of s.split(' ').slice(0, 4)) q = q.or(kind === 'chemist' ? ['code', 'registered_name', 'trading_name', 'address', 'city'].map(c => `${c}.ilike.%${w}%`).join(',')
      : kind === 'doctor' ? ['code', 'name', 'specialty', 'territory', 'hq', 'mr_name'].map(c => `${c}.ilike.%${w}%`).join(',') : `name.ilike.%${w}%`)
    const loc = term(p.loc)
    if (loc) for (const w of loc.split(' ').slice(0, 4)) q = q.or(kind === 'chemist' ? ['address', 'city'].map(c => `${c}.ilike.%${w}%`).join(',') : kind === 'doctor' ? ['territory', 'hq'].map(c => `${c}.ilike.%${w}%`).join(',') : `country.ilike.%${w}%`)
    if (kind === 'doctor') {
      if (term(p.territory)) q = q.ilike('territory', `%${term(p.territory)}%`)
      if (term(p.specialty)) q = q.ilike('specialty', `%${term(p.specialty)}%`)
    }
    if (term(p.country)) q = q.ilike('country', `%${term(p.country)}%`)
    if (p.status === 'active') q = q.eq('active', true)
    if (p.status === 'inactive') q = q.eq('active', false)
    if (ids && ids.length <= 1000) q = q.in('id', ids)
    return q.order(kind === 'chemist' ? 'registered_name' : 'name').order('id').range(a, Math.min(b, CANDIDATE_CAP - 1))
  })
  let out = rows.slice(0, CANDIDATE_CAP)
  if (ids && ids.length > 1000) { const set = new Set(ids); out = out.filter(r => set.has(r.id)) }
  return { rows: out, capped: rows.length >= CANDIDATE_CAP }
}

export async function usageFor(sb: SupabaseClient, orgId: string, kind: Kind, ids: string[]): Promise<Map<string, Usage[]>> {
  const m = new Map<string, Usage[]>()
  for (const part of chunk(ids, 400)) {
    const { data, error } = await sb.rpc('cleanup_usage', { p_org: orgId, p_kind: kind, p_ids: part })
    if (error) throw new Error(error.message)
    for (const r of (data ?? []) as { id: string; source: string; n: number | string; blocks: boolean }[])
      m.set(r.id, [...(m.get(r.id) ?? []), { id: r.id, source: r.source, n: Number(r.n), blocks: r.blocks }])
  }
  return m
}

const cellsOf = (kind: Kind, r: Rec): string[] => kind === 'chemist'
  ? [r.code ?? '', r.registered_name ?? '', [r.address, r.city].filter(Boolean).join(', '), r.active ? 'Active' : 'Inactive']
  : kind === 'doctor' ? [r.code ?? '', r.name ?? '', [r.territory, r.hq].filter(Boolean).join(' / '), r.active ? 'Active' : 'Inactive']
  : [r.name ?? '', r.country ?? '', r.active ? 'Active' : 'Inactive']

/** Every record that matches the filters, with what uses it. The usage filter is applied here. */
export async function findMatches(sb: SupabaseClient, orgId: string, kind: Kind, p: Params): Promise<{ rows: Row[]; capped: boolean }> {
  const { rows, capped } = await candidates(sb, orgId, kind, p)
  const usage = await usageFor(sb, orgId, kind, rows.map(r => r.id))
  let out: Row[] = rows.map(r => {
    const u = usage.get(r.id) ?? []
    return { id: r.id, cells: cellsOf(kind, r), active: !!r.active, blocked: isBlocked(u), usedBy: usedByText(u) }
  })
  if (p.usage === 'unused') out = out.filter(r => r.usedBy === 'Nothing')
  else if (p.usage === 'blocked') out = out.filter(r => r.blocked)
  else if (p.usage === 'deletable') out = out.filter(r => !r.blocked)
  return { rows: out, capped }
}
