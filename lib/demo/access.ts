import 'server-only'
import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { DEMO_SECTIONS } from './public-sections'

/** Who may open the client demo (/demo). The rules live in the database (migration 70); this file makes the codes and tokens. */
export const DEMO_COOKIE = 'demo_access'
export const cleanEmail = (v: unknown) => String(v ?? '').trim().toLowerCase().slice(0, 254)
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
export const newToken = () => randomBytes(32).toString('base64url')
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex')

/** Six digits are easy to guess from a plain hash, so the hash also needs a server secret. */
export function codeHash(email: string, code: string) {
  const secret = process.env.APP_ENCRYPTION_KEY
  if (!secret) throw new Error('APP_ENCRYPTION_KEY is not configured')
  return createHmac('sha256', secret).update(`demo-code:${cleanEmail(email)}:${code}`).digest('hex')
}

/** The section whose video is at this path, if any. */
export const demoVideoSection = (path: string) => DEMO_SECTIONS.find(s => path === `/demo/${s.slug}.mp4`)?.slug ?? null

/** True only for a live session of an approved guest. Any error means no. */
export async function demoAllowed(token: string | undefined, section: string | null = null): Promise<boolean> {
  if (!token || token.length > 100) return false
  try {
    const { data, error } = await supabaseAdmin().rpc('demo_session_check', { p_token_hash: tokenHash(token), p_section: section })
    return !error && data === true
  } catch { return false }
}
