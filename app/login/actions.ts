'use server'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { supabaseServer } from '@/lib/supabase/server'
import { back } from '@/lib/auth'

const Creds = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200), next: z.string().optional() })

/** Where to send someone right after authentication. */
export async function landing(next?: string) {
  const sb = await supabaseServer()
  await sb.rpc('activate_my_memberships')
  const { data: isPlatform } = await sb.rpc('am_i_platform_admin')
  const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel()
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : null
  if (isPlatform && aal?.currentLevel !== 'aal2') redirect('/security?next=' + encodeURIComponent(safeNext ?? '/admin'))
  if (safeNext) redirect(safeNext)
  if (isPlatform) redirect('/admin')
  const { data: mems } = await sb.rpc('my_memberships')
  const active = (mems ?? []).filter((m: { status: string }) => m.status === 'active')
  if (active.length === 0) redirect('/login?error=' + encodeURIComponent('Your account is not linked to an organisation yet. Ask your administrator.'))
  redirect(`/o/${active[0].slug}`)
}

export async function signIn(formData: FormData) {
  const parsed = Creds.safeParse(Object.fromEntries(formData))
  if (!parsed.success) back('/login', 'error', 'Enter a valid email and password.')
  const sb = await supabaseServer()
  const { error } = await sb.auth.signInWithPassword({ email: parsed.data.email, password: parsed.data.password })
  // Generic message: never reveal whether the account exists.
  if (error) back('/login', 'error', 'Incorrect email or password.')
  await landing(parsed.data.next)
}

export async function sendReset(formData: FormData) {
  const email = z.string().email().safeParse(formData.get('email'))
  if (email.success) {
    const sb = await supabaseServer()
    await sb.auth.resetPasswordForEmail(email.data, { redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL}/auth/confirm?next=/set-password` })
  }
  back('/forgot-password', 'ok', 'If that email has an account, a reset link is on its way.')
}

export async function signOut() {
  const sb = await supabaseServer()
  await sb.auth.signOut()
  redirect('/login')
}
