'use server'
import { APP_NAME } from '@/lib/brand'
import { z } from 'zod'
import { requirePlatformAdmin, back } from '@/lib/auth'
import { createAccessLink, emailAccessLink } from '@/lib/invite'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { redirect } from 'next/navigation'

export async function createOrg(formData: FormData) {
  const { sb } = await requirePlatformAdmin()
  const p = z.object({
    name: z.string().trim().min(2).max(120), slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
    country: z.string().trim().toUpperCase().length(2), currency: z.string().trim().toUpperCase().length(3), plan: z.string().trim().min(1).max(40),
  }).safeParse(Object.fromEntries(formData))
  if (!p.success) back('/admin', 'error', 'Check name, slug (lowercase letters, digits, hyphens), 2-letter country and 3-letter currency.')
  const { data, error } = await sb.rpc('platform_create_organization', { p_name: p.data.name, p_slug: p.data.slug, p_country: p.data.country, p_currency: p.data.currency, p_plan: p.data.plan })
  if (error) back('/admin', 'error', error.message.includes('duplicate') ? 'That slug is taken.' : error.message)
  redirect(`/admin/orgs/${data}?ok=${encodeURIComponent('Organisation created. Invite its first Org Admin.')}`)
}

export async function inviteOrgUser(orgId: string, formData: FormData) {
  const path = `/admin/orgs/${orgId}`
  const { sb } = await requirePlatformAdmin()
  const p = z.object({ email: z.string().email().max(254).transform(s => s.toLowerCase()), role: z.string().min(2).max(60) }).safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Enter a valid email and role.')
  const link = await createAccessLink(p.data.email)
  if (!link.ok) back(path, 'error', 'Could not prepare the invitation: ' + link.error)
  const { error } = await sb.rpc('platform_add_member', { p_org: orgId, p_user: link.userId, p_role_name: p.data.role })
  if (error) back(path, 'error', error.message)
  const { data: org } = await sb.rpc('platform_org_stats')
  const orgName = (org ?? []).find((o: { org_id: string }) => o.org_id === orgId)?.name ?? APP_NAME
  const sent = await emailAccessLink(p.data.email, orgName, link.url, link.kind)
  if (!sent.ok) back(path, 'error', `User linked, but the email failed: ${sent.error}`)
  back(path, 'ok', `Invitation sent to ${p.data.email}.`)
}

export async function setOrgStatus(orgId: string, status: 'active' | 'suspended') {
  const { sb } = await requirePlatformAdmin()
  const { error } = await sb.rpc('platform_set_org_status', { p_org: orgId, p_status: status })
  if (error) back(`/admin/orgs/${orgId}`, 'error', error.message)
  back(`/admin/orgs/${orgId}`, 'ok', status === 'suspended' ? 'Organisation suspended. All its users are locked out.' : 'Organisation reactivated.')
}
