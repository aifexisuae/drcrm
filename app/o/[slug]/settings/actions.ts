'use server'
import { revalidatePath } from 'next/cache'
import { loadOrg, back } from '@/lib/auth'
import { isTheme, THEMES } from '@/lib/ui/themes'

/** Saves the look this person chose. It is personal: nobody else's screens change. */
export async function saveMyTheme(slug: string, fd: FormData) {
  const path = `/o/${slug}/settings`
  const { sb, user } = await loadOrg(slug, path)
  const theme = String(fd.get('theme') ?? '')
  if (!isTheme(theme)) back(path, 'error', 'Choose one of the looks shown.')
  const { error } = await sb.from('user_preferences').upsert({ user_id: user.id, ui_theme: theme, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) back(path, 'error', 'Could not save your choice. Please try again.')
  revalidatePath(`/o/${slug}`, 'layout')
  back(path, 'ok', `Look changed to ${THEMES.find(t => t.id === theme)!.label}.`)
}
