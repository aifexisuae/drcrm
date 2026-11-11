import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/notify'

/**
 * Creates (or finds) the auth user and a one-time link, WITHOUT sending anything.
 * New email -> invite link. Existing user -> recovery link (lets them set a password).
 */
export async function createAccessLink(email: string): Promise<{ ok: true; userId: string; url: string; kind: 'invite' | 'recovery' } | { ok: false; error: string }> {
  const admin = supabaseAdmin()
  const site = process.env.NEXT_PUBLIC_SITE_URL
  if (!site) return { ok: false, error: 'NEXT_PUBLIC_SITE_URL is not configured' }
  for (const kind of ['invite', 'recovery'] as const) {
    const { data, error } = await admin.auth.admin.generateLink({ type: kind, email } as Parameters<typeof admin.auth.admin.generateLink>[0])
    if (!error && data?.properties?.hashed_token && data.user?.id) {
      const url = `${site}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=${kind}&next=/set-password`
      return { ok: true, userId: data.user.id, url, kind }
    }
    if (kind === 'recovery') return { ok: false, error: error?.message ?? 'Could not create the link' }
  }
  return { ok: false, error: 'Could not create the link' }
}

export async function emailAccessLink(email: string, orgName: string, url: string, kind: 'invite' | 'recovery') {
  const invite = kind === 'invite'
  return sendEmail(
    email,
    invite ? `You have been invited to ${orgName}` : `Set your password for ${orgName}`,
    invite
      ? `You have been invited to join ${orgName} on Nemus CRM.\n\nUse the button below to set your password and sign in. The link works once and expires soon.`
      : `Use the button below to set a new password for your ${orgName} account on Nemus CRM. The link works once and expires soon.\n\nIf you did not expect this email, you can ignore it.`,
    { fromName: orgName, button: { label: invite ? 'Accept invitation' : 'Set password', url } },
  )
}
