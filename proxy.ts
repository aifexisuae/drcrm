import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { DEMO_COOKIE, demoAllowed, demoVideoSection } from '@/lib/demo/access'

const PUBLIC = ['/login', '/auth', '/forgot-password', '/api/cron', '/api/agent/webhook', '/demo']

export async function proxy(request: NextRequest) {
  // Client demo videos and pictures: only for a verified guest, checked on every request so that removing a guest works at once.
  let asked = request.nextUrl.pathname
  try { asked = decodeURIComponent(asked) } catch { /* keep the raw path */ }   // "/%64emo/…" is the same file
  if (asked.startsWith('/demo/')) {
    if (!(await demoAllowed(request.cookies.get(DEMO_COOKIE)?.value, demoVideoSection(asked)))) return new NextResponse('Not available', { status: 403, headers: { 'Cache-Control': 'no-store' } })
    const file = NextResponse.next()
    file.headers.set('Cache-Control', 'private, no-cache')
    return file
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const isDev = process.env.NODE_ENV === 'development'
  const supabaseOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin : ''
  const wsOrigin = supabaseOrigin.replace(/^http/, 'ws')
  const csp = [
    `default-src 'self'`,
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}' 'unsafe-inline'`,
    // A nonce makes browsers ignore 'unsafe-inline' above, which also blocks style="..." attributes in server-rendered pages (usage bars showed full and green after a reload). Allow style attributes only; scripts stay locked down.
    `style-src-attr 'unsafe-inline'`,
    `img-src 'self' blob: data:`,
    `font-src 'self'`,
    `connect-src 'self' ${supabaseOrigin} ${wsOrigin}`,
    `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`,
    isDev ? '' : 'upgrade-insecure-requests',
  ].filter(Boolean).join('; ')

  const headers = new Headers(request.headers)
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', csp)

  let response = NextResponse.next({ request: { headers } })
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request: { headers } })
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
        },
      },
    },
  )
  // Refreshes the session cookie. Authorisation is NOT decided here: every page and action re-checks via RLS.
  const { data } = await supabase.auth.getClaims()
  const path = request.nextUrl.pathname
  const isPublic = PUBLIC.some(p => path === p || path.startsWith(p + '/'))
  if (!data?.claims && !isPublic) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('next', path)
    const redirect = NextResponse.redirect(url)
    response.cookies.getAll().forEach(c => redirect.cookies.set(c))
    return redirect
  }
  // The guided demo is one self-contained page (inline script and style, Google Fonts, no network calls). It gets its own policy.
  const isDemo = /^\/o\/[^/]+\/demo\/play$/.test(path)
  const demoCsp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
  // The client demo (/demo) is also self-contained: only its own videos, pictures and form, and Google Fonts. The route itself checks who may see it.
  const clientDemoCsp = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; media-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  response.headers.set('Content-Security-Policy', path === '/demo' ? clientDemoCsp : isDemo ? demoCsp : csp)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)', '/demo/:path*'],
}
