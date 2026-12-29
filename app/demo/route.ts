import { cookies, headers } from 'next/headers'
import { APP_NAME } from '@/lib/brand'
import { defer } from '@/lib/defer'
import { sendEmail } from '@/lib/notify'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { cleanEmail, codeHash, DEMO_COOKIE, demoAllowed, newCode, newToken, tokenHash } from '@/lib/demo/access'
import { demoGateHtml } from '@/lib/demo/gate-page'
import { publicDemoHtml } from '@/lib/demo/public-page'

/** The client demo. Approved guests only: they enter their email, get a 6-digit code, and stay verified in that browser until the platform admin removes them. */
const site = () => (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '')
const page = (html: string, status = 200) => new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } })
// One address may ask for 20 codes and try 30 codes in 15 minutes. The database also limits each guest: a code a minute, 10 a day, 5 tries a code.
const LIMIT = { email: 20, code: 30, window: 900 }

export async function GET() {
  const ok = await demoAllowed((await cookies()).get(DEMO_COOKIE)?.value)
  return page(ok ? publicDemoHtml(site()) : demoGateHtml(site(), { step: 'email' }))
}

export async function POST(request: Request) {
  const h = await headers()
  const origin = h.get('origin')
  if (origin && origin !== 'null' && new URL(origin).host !== h.get('host')) return page(demoGateHtml(site(), { step: 'email', error: 'Please try again from this page.' }), 403)
  const form = await request.formData().catch(() => new FormData())
  const step = form.get('step') === 'code' ? 'code' : 'email'
  const email = cleanEmail(form.get('email'))
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return page(demoGateHtml(site(), { step: 'email', error: 'Enter a valid email address.' }), 400)

  const db = supabaseAdmin()
  const ip = (h.get('x-real-ip') ?? h.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim().slice(0, 64)
  const key = `demo:${step}:${ip}`
  const wait = await db.rpc('throttle_wait', { p_key: key })
  if (wait.error || Number(wait.data ?? 0) > 0) return page(demoGateHtml(site(), { step, email, error: wait.error ? 'Something went wrong. Please try again later.' : 'Too many attempts. Please try again in 15 minutes.' }), 429)
  await db.rpc('throttle_hit', { p_key: key, p_limit: LIMIT[step], p_window_seconds: LIMIT.window, p_block_seconds: LIMIT.window })

  if (step === 'email') {
    // The answer is the same for every address and is sent before the email, so the page never tells who has been invited.
    const code = newCode()
    await defer(async () => {
      const { data: guest, error } = await db.rpc('demo_code_start', { p_email: email, p_code_hash: codeHash(email, code) })
      if (error) console.error('demo_code_start', error.message)
      if (!guest) return
      const sent = await sendEmail(email, `${code} is your ${APP_NAME} demo code`, `Your code to open the ${APP_NAME} demo is:\n\n${code}\n\nIt works once, for 10 minutes. If you did not ask for it, you can ignore this email.`)
        .catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : 'send failed' }))
      if (!sent.ok) await db.rpc('demo_mail_failed', { p_id: guest, p_error: sent.error ?? 'send failed' })
    })
    return page(demoGateHtml(site(), { step: 'code', email }))
  }

  const code = String(form.get('code') ?? '').replace(/\s/g, '')
  const token = newToken()
  const { data: ok } = /^\d{6}$/.test(code) ? await db.rpc('demo_code_verify', { p_email: email, p_code_hash: codeHash(email, code), p_token_hash: tokenHash(token) }) : { data: false }
  if (ok !== true) return page(demoGateHtml(site(), { step: 'code', email, error: 'That code is not right, or it has expired. Check it, or ask for a new one.' }), 401)
  // 400 days is the longest a browser keeps a cookie. Access itself ends when the guest is removed.
  const cookie = `${DEMO_COOKIE}=${token}; Path=/demo; Max-Age=${400 * 86400}; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`
  return new Response(null, { status: 303, headers: { Location: '/demo', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } })
}
