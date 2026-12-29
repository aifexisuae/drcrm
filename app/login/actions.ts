'use server'
import { APP_NAME } from '@/lib/brand'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { supabaseServer } from '@/lib/supabase/server'
import { back } from '@/lib/auth'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { emailAccessLink } from '@/lib/invite'
import { safePath } from '@/lib/safe-path'
import { headers } from 'next/headers'
import { createHash } from 'node:crypto'

const sha = (v: string) => createHash('sha256').update(v.trim().toLowerCase()).digest('hex').slice(0, 32)
async function clientIp() {
  const h = await headers()
  return (h.get('x-real-ip') ?? h.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim().slice(0, 64)
}
const WAIT = (s: number) => `Too many attempts. Try again in ${Math.max(1, Math.ceil(s / 60))} minute${s > 60 ? 's' : ''}.`
// Sign-in: 6 wrong passwords for one email, or 30 from one address, in 15 minutes blocks that email or address for 15 minutes.
const LOGIN = { limit: 6, ipLimit: 30, window: 900, block: 900 }
// Reset emails: 3 per email and 10 per address in an hour.
const RESET = { limit: 3, ipLimit: 10, window: 3600, block: 3600 }

const Creds = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200), next: z.string().optional() })

/** Where to send someone right after authentication. */
export async function landing(next?: string) {
  const sb = await supabaseServer()
  await sb.rpc('activate_my_memberships')
  const { data: isPlatform } = await sb.rpc('am_i_platform_admin')
  const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel()
  const safeNext = next && safePath(next, '') ? safePath(next, '') : null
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
  const admin = supabaseAdmin()
  const ek = `login:email:${sha(parsed.data.email)}`, ik = `login:ip:${await clientIp()}`
  const wait = Math.max(Number((await admin.rpc('throttle_wait', { p_key: ek })).data ?? 0), Number((await admin.rpc('throttle_wait', { p_key: ik })).data ?? 0))
  if (wait > 0) back('/login', 'error', WAIT(wait))
  const sb = await supabaseServer()
  const { error } = await sb.auth.signInWithPassword({ email: parsed.data.email, password: parsed.data.password })
  // Generic message: never reveal whether the account exists.
  if (error) {
    await admin.rpc('throttle_hit', { p_key: ek, p_limit: LOGIN.limit, p_window_seconds: LOGIN.window, p_block_seconds: LOGIN.block })
    await admin.rpc('throttle_hit', { p_key: ik, p_limit: LOGIN.ipLimit, p_window_seconds: LOGIN.window, p_block_seconds: LOGIN.block })
    back('/login', 'error', 'Incorrect email or password.')
  }
  await admin.rpc('throttle_clear', { p_key: ek })
  await landing(parsed.data.next)
}

export async function sendReset(formData: FormData) {
  const email = z.string().email().safeParse(formData.get('email'))
  if (email.success) {
    const addr = email.data.toLowerCase()
    const admin = supabaseAdmin()
    // Every request counts, whether or not the account exists, so the answer stays identical. Over the limit, nothing is sent.
    const e = Number((await admin.rpc('throttle_hit', { p_key: `reset:email:${sha(addr)}`, p_limit: RESET.limit + 1, p_window_seconds: RESET.window, p_block_seconds: RESET.block })).data ?? 0)
    const i = Number((await admin.rpc('throttle_hit', { p_key: `reset:ip:${await clientIp()}`, p_limit: RESET.ipLimit + 1, p_window_seconds: RESET.window, p_block_seconds: RESET.block })).data ?? 0)
    if (e > 0 || i > 0) back('/forgot-password', 'ok', 'If that email has an account, a reset link is on its way.')
    const { data: prof } = await admin.from('profiles').select('id').eq('email', addr).maybeSingle()
    if (prof) {   // only existing accounts; the response below is identical either way
      const { data: m } = await admin.from('memberships').select('organization:organizations(name)').eq('user_id', prof.id).limit(1).maybeSingle()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const orgName = ((m as any)?.organization?.name as string) ?? APP_NAME
      const { data, error } = await admin.auth.admin.generateLink({ type: 'recovery', email: addr })
      if (!error && data?.properties?.hashed_token) {
        const url = `${process.env.NEXT_PUBLIC_SITE_URL}/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=recovery&next=/set-password`
        await emailAccessLink(addr, orgName, url, 'recovery')
      }
    }
  }
  back('/forgot-password', 'ok', 'If that email has an account, a reset link is on its way.')
}

export async function signOut() {
  const sb = await supabaseServer()
  await sb.auth.signOut()
  redirect('/login')
}
