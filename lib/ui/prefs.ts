import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { themeOf, type ThemeId } from './themes'

/** The signed-in person's chosen look. Never throws: a missing row or any error gives the default look. */
export async function myTheme(sb: SupabaseClient, userId: string): Promise<ThemeId> {
  try {
    const { data } = await sb.from('user_preferences').select('ui_theme').eq('user_id', userId).maybeSingle()
    return themeOf(data?.ui_theme)
  } catch { return themeOf(null) }
}
