'use server'
import { z } from 'zod'
import { loadOrg, assertPerm, back, type Row } from '@/lib/auth'
import { createAccessLink, emailAccessLink } from '@/lib/invite'

const Invite = z.object({ email: z.string().email().max(254).transform(s => s.toLowerCase()), role_id: z.string().uuid(), territory: z.string().max(80).optional() })

export async function inviteUser(slug: string, formData: FormData) {
  const path = `/o/${slug}/team`
  const { sb, org } = await loadOrg(slug, path)
  const p = Invite.safeParse(Object.fromEntries(formData))
  if (!p.success) back(path, 'error', 'Enter a valid email and choose a role.')
  try { await assertPerm(sb, org.id, 'users.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  const link = await createAccessLink(p.data.email)
  if (!link.ok) back(path, 'error', 'Could not prepare the invitation: ' + link.error)
  const uid = link.userId
  // Insert as the caller so RLS and the no-escalation trigger apply.
  const { error } = await sb.from('memberships').insert({ org_id: org.id, user_id: uid, role_id: p.data.role_id, status: 'invited', territory: p.data.territory || null })
  if (error) {
    if (!error.message.includes('duplicate')) back(path, 'error', error.message)
    // Already added: if they never got in, send a fresh link instead of refusing.
    const { data: ex } = await sb.from('memberships').select('id,status').eq('org_id', org.id).eq('user_id', uid).maybeSingle()
    if (ex?.status === 'invited') back(path, ...(await resend(sb, org, p.data.email, 'invite', uid)))
    back(path, 'error', ex?.status === 'disabled' ? 'That user is disabled in this organisation. Re-enable them on their member page.' : 'That user is already active in this organisation. Use "Send password link" on the Team list if they cannot sign in.')
  }
  const sent = await emailAccessLink(p.data.email, org.name, link.url, link.kind)
  await sb.rpc('log_event', { p_org: org.id, p_action: 'user.invited', p_entity: 'membership', p_entity_id: uid, p_details: { email: p.data.email } })
  if (!sent.ok) back(path, 'error', `Added ${p.data.email}, but the email failed: ${sent.error}. Fix email settings and use Forgot password, or share a password manually.`)
  back(path, 'ok', `Invitation sent to ${p.data.email}.`)
}

export async function updateMember(slug: string, formData: FormData) {
  const id0 = String(formData.get('id') ?? '')
  const path = formData.get('from') === 'detail' && /^[0-9a-f-]{36}$/.test(id0) ? `/o/${slug}/team/${id0}` : `/o/${slug}/team`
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

/** Sends a fresh one-time link. The old link stops working as soon as a new one is made. Returns the flash to show. */
async function resend(sb: Awaited<ReturnType<typeof loadOrg>>['sb'], org: Row, email: string, kind: 'invite' | 'recovery', uid: string): Promise<['ok' | 'error', string]> {
  const link = await createAccessLink(email)
  if (!link.ok) return ['error', 'Could not prepare the link: ' + link.error]
  const sent = await emailAccessLink(email, org.name, link.url, kind)
  await sb.rpc('log_event', { p_org: org.id, p_action: kind === 'invite' ? 'user.invite_resent' : 'user.password_link_sent', p_entity: 'membership', p_entity_id: uid, p_details: { email } })
  if (!sent.ok) return ['error', `The email to ${email} failed: ${sent.error}. Check email settings.`]
  return ['ok', kind === 'invite' ? `A new invitation was sent to ${email}. The earlier link no longer works.` : `A password link was sent to ${email}.`]
}

export async function resendAccess(slug: string, membershipId: string) {
  const path = `/o/${slug}/team`
  const { sb, org } = await loadOrg(slug, path)
  try { await assertPerm(sb, org.id, 'users.manage') } catch (e) { back(path, 'error', (e as Error).message) }
  if (!/^[0-9a-f-]{36}$/i.test(membershipId)) back(path, 'error', 'Invalid input.')
  const { data: m } = await sb.from('memberships').select('user_id,status,profile:profiles!memberships_user_id_fkey(email)').eq('id', membershipId).eq('org_id', org.id).maybeSingle()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const email = String((m as any)?.profile?.email ?? '').toLowerCase()
  if (!m || !email) back(path, 'error', 'Member not found.')
  if (m!.status === 'disabled') back(path, 'error', 'This member is disabled. Re-enable them first.')
  back(path, ...(await resend(sb, org, email, m!.status === 'invited' ? 'invite' : 'recovery', m!.user_id)))
}
