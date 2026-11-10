import 'server-only'
import { createClient } from '@supabase/supabase-js'

/**
 * Service-role client: BYPASSES row level security. Use only for the few operations that cannot be done as the user
 * (inviting auth users, reading encrypted AI keys, the email outbox). Always authorise the caller first.
 */
export function supabaseAdmin() {
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('SUPABASE_SECRET_KEY is not configured')
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false, autoRefreshToken: false } })
}
