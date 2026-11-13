import 'server-only'
import type { OrgCtx } from './auth'
import { supabaseAdmin } from '@/lib/supabase/admin'

export type Person = { id: string; label: string }

/** People in the organisation, for MR/ASM pickers and for showing who did what. Names are read with the service client so roles without Team access still see who an MR or ASM is; the caller is already a verified member of this organisation. */
export async function people(ctx: OrgCtx): Promise<Person[]> {
  const { data } = await supabaseAdmin()
    .from('memberships')
    .select('user_id,profile:profiles!memberships_user_id_fkey(email,full_name)')
    .eq('org_id', ctx.org.id)
    .in('status', ['active', 'invited'])
  const seen = new Set<string>()
  const out: Person[] = []
  for (const m of data ?? []) {
    if (seen.has(m.user_id)) continue
    seen.add(m.user_id)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = (m as any).profile
    out.push({ id: m.user_id, label: p?.full_name || p?.email || m.user_id.slice(0, 8) })
  }
  return out.sort((a, b) => a.label.localeCompare(b.label))
}

export function nameOf(list: Person[], id: string | null | undefined): string {
  if (!id) return '—'
  return list.find(p => p.id === id)?.label ?? id.slice(0, 8)
}
