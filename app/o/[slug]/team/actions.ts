'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'

const Invite = z.object({ email: z.string().email().max(254).transform(s => s.toLowerCase()), role_id: z.string().uuid(), territory: z.string().max(80).optional() })

export async function inviteUser(slug: string, formData: FormData) {
  const path = `/o/${slug}/team`
  const { sb, org } = await loadOrg(slug, path)
  const p = Invite.safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Enter a valid email and choose a role.')
  try { await assertPerm(sb, org.id, 'users.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const admin = supabaseAdmin()
  const { data: inv, error: ie } = await admin.auth.admin.inviteUserByEmail(p.data.email, { redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL}/auth/confirm?next=/set-password` })
  let uid = inv?.user?.id
  if (ie) {
    // Already registered: link the existing account instead
    const { data: prof } = await admin.from('profiles').select('id').eq('email', p.data.email).maybeSingle()
    if (!prof) back(path, 'error', 'Could not send the invitation: ' + ie.message)
    uid = prof!.id
  }
  // Insert as the caller so RLS and the no-escalation trigger apply.
  const { error } = await sb.from('memberships').insert({ org_id: org.id, user_id: uid, role_id: p.data.role_id, status: 'invited', territory: p.data.territory || null })
  if (error) back(path, 'error', error.message.includes('duplicate') ? 'That user is already in this organisation.' : error.message)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'user.invited', p_entity: 'membership', p_entity_id: uid, p_details: { email: p.data.email } })
  back(path, 'ok', `Invitation sent to ${p.data.email}.`)
}

export async function updateMember(slug: string, formData: FormData) {
  const path = `/o/${slug}/team`
  const { sb, org } = await loadOrg(slug, path)
  const id = z.string().uuid().safeParse(formData.get('id'))
  const role = z.string().uuid().safeParse(formData.get('role_id'))
  const status = z.enum(['active', 'disabled', 'invited']).safeParse(formData.get('status'))
  if (!id.success || !role.success || !status.success) back(path, 'error', 'Invalid input.')
  const { error, count } = await sb.from('memberships').update({ role_id: role.data, status: status.data }, { count: 'exact' }).eq('id', id.data).eq('org_id', org.id)
  if (error) back(path, 'error', error.message)
  if (!count) back(path, 'error', 'Not permitted or not found.')
  back(path, 'ok', 'Member updated.')
}
