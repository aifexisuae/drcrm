import { type NextRequest, NextResponse } from 'next/server'
import { supabaseServer } from '@/lib/supabase/server'

/** PKCE code exchange (OAuth, magic link started from this app). */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code')
  const rawNext = request.nextUrl.searchParams.get('next') ?? '/'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/'
  const url = request.nextUrl.clone()
  if (code) {
    const sb = await supabaseServer()
    const { error } = await sb.auth.exchangeCodeForSession(code)
    if (!error) { url.pathname = next; url.search = ''; return NextResponse.redirect(url) }
  }
  url.pathname = '/login'; url.search = '?error=' + encodeURIComponent('Sign-in link is invalid or has expired.')
  return NextResponse.redirect(url)
}
