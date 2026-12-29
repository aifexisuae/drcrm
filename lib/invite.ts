import { APP_NAME } from '@/lib/brand'
import 'server-only'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/notify'

/**
 * Creates (or finds) the auth user and a one-time sign-in link WITHOUT any email from Supabase.
 * Supabase's own "invite" generator sends its default email, so we never use it: the user is created confirmed,
 * and the link is a recovery link that lets them set a password. Our own email (Resend) carries the link.
 */
export async function createAccessLink(email: string): Promise<{ ok: true; userId: string; url: string; kind: 'invite' | 'recovery' } | { ok: false; error: string }> {
  const admin = supabaseAdmin()
  const site = process.env.NEXT_PUBLIC_SITE_URL
  if (!site) return { ok: false, error: 'NEXT_PUBLIC_SITE_URL is not configured' }

  let userId: string | undefined
  let kind: 'invite' | 'recovery' = 'invite'
  const created = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (created.data?.user?.id) {
    userId = created.data.user.id
  } else {
    // Already registered: reuse the account
    kind = 'recovery'
    const { data: prof } = await admin.from('profiles').select('id').eq('email', email).maybeSingle()
    userId = prof?.id
    if (!userId) return { ok: false, error: created.error?.message ?? 'Could not create the user' }
  }

  const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email })
  if (error || !data?.properties?.hashed_token) return { ok: false, error: error?.message ?? 'Could not create the link' }
  const url = `${site}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=recovery&next=/set-password`
  return { ok: true, userId, url, kind }
}

export async function emailAccessLink(email: string, orgName: string, url: string, kind: 'invite' | 'recovery') {
  const invite = kind === 'invite'
  return sendEmail(
    email,
    invite ? `You have been invited to ${orgName}` : `Set your password for ${orgName}`,
    invite
      ? `You have been invited to join ${orgName} on ${APP_NAME}.\n\nUse the button below to set your password and sign in. The link works once and expires soon.`
      : `Use the button below to set a new password for your ${orgName} account on ${APP_NAME}. The link works once and expires soon.\n\nIf you did not expect this email, you can ignore it.`,
    { fromName: orgName, button: { label: invite ? 'Accept invitation' : 'Set password', url } },
  )
}
