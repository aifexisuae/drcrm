import { type NextRequest, NextResponse } from 'next/server'
import type { EmailOtpType } from '@supabase/supabase-js'
import { supabaseServer } from '@/lib/supabase/server'

/** Target of invite, recovery and magic-link emails. Configure the Supabase email templates to link here:
 *  {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&next=/set-password */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl
  const token_hash = searchParams.get('token_hash')
  const type = searchParams.get('type') as EmailOtpType | null
  const rawNext = searchParams.get('next') ?? '/set-password'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/set-password'
  const url = request.nextUrl.clone()
  if (token_hash && type) {
    const sb = await supabaseServer()
    const { error } = await sb.auth.verifyOtp({ type, token_hash })
    if (!error) { url.pathname = next; url.search = ''; return NextResponse.redirect(url) }
  }
  url.pathname = '/login'; url.search = '?error=' + encodeURIComponent('That link is invalid or has expired. Ask for a new one.')
  return NextResponse.redirect(url)
}
