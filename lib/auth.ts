import 'server-only'
import { cache } from 'react'
import { redirect, notFound } from 'next/navigation'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { supabaseServer } from './supabase/server'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>
export type OrgCtx = { sb: SupabaseClient; user: User; org: Row; perms: string[]; roleName: string }

export async function requireUser() {
  const sb = await supabaseServer()
  const { data: { user } } = await sb.auth.getUser()   // verifies the JWT with the auth server
  if (!user) redirect('/login')
  return { sb, user }
}

export async function aalOf(sb: SupabaseClient) {
  const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel()
  return { current: data?.currentLevel ?? 'aal1', next: data?.nextLevel ?? 'aal1' }
}

/** Loads the organisation for a URL slug. RLS means a non-member simply gets "not found", never another tenant's data. */
const loadOrgBase = cache(async (slug: string) => {
  // Three independent look-ups at once (who is signed in, which organisation, which security level) instead of one after the other.
  const sb = await supabaseServer()
  const [{ data: { user } }, { data: org }, { current }] = await Promise.all([
    sb.auth.getUser(),   // verifies the JWT with the auth server
    sb.from('organizations').select('*').eq('slug', slug).maybeSingle(),
    aalOf(sb),
  ])
  if (!user) redirect('/login')
  if (!org) notFound()
  const [{ data: perms }, { data: mem }] = await Promise.all([
    sb.rpc('my_permissions', { p_org: org.id }),
    sb.from('memberships').select('role:roles(name)').eq('org_id', org.id).eq('user_id', user.id).maybeSingle(),
  ])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const roleName = ((mem as any)?.role?.name as string) ?? 'Support (read-only)'
  return { ctx: { sb, user, org, perms: (perms as string[]) ?? [], roleName } as OrgCtx, aal: current }
})

export async function loadOrg(slug: string, path: string): Promise<OrgCtx> {
  const { ctx, aal } = await loadOrgBase(slug)
  if (ctx.org.require_mfa && aal !== 'aal2') redirect(`/security?next=${encodeURIComponent(path)}`)
  return ctx
}

export const can = (ctx: OrgCtx, perm: string) => perm === '' || ctx.perms.includes(perm)

export function requirePerm(ctx: OrgCtx, perm: string) {
  if (!can(ctx, perm)) redirect(`/o/${ctx.org.slug}?denied=${encodeURIComponent(perm)}`)
}

/** Server actions must re-check permission themselves. The database also enforces it, this gives a clean error. */
export async function assertPerm(sb: SupabaseClient, orgId: string, perm: string) {
  const { data } = await sb.rpc('has_permission', { p_org: orgId, p_perm: perm })
  if (data !== true) throw new Error(`You do not have permission (${perm}).`)
}

export async function requirePlatformAdmin() {
  const { sb, user } = await requireUser()
  const { data: isAdmin } = await sb.rpc('am_i_platform_admin')
  if (isAdmin !== true) notFound()
  const { current } = await aalOf(sb)
  if (current !== 'aal2') redirect('/security?next=/admin')
  return { sb, user }
}

export function flash(searchParams: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  return { error: one(searchParams.error), ok: one(searchParams.ok) }
}

export function back(path: string, kind: 'ok' | 'error', message: string): never {
  const u = new URL(path, 'http://x')
  u.searchParams.set(kind, message.slice(0, 400))
  redirect(u.pathname + u.search)
}
