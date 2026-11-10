'use server'
import { revalidatePath } from 'next/cache'
import { loadOrg, back } from '@/lib/auth'
import { EVENT_TYPES } from '@/lib/permissions'

export async function markAllRead(slug: string) {
  const { sb, user, org } = await loadOrg(slug, `/o/${slug}`)
  await sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', user.id).eq('org_id', org.id).is('read_at', null)
  revalidatePath(`/o/${slug}`, 'layout')
}

export async function savePrefs(slug: string, formData: FormData) {
  const { sb, user, org } = await loadOrg(slug, `/o/${slug}/notifications`)
  const rows = EVENT_TYPES.map(e => ({
    user_id: user.id, org_id: org.id, event_type: e.type,
    in_app: formData.get(`in_${e.type}`) === 'on', email: formData.get(`em_${e.type}`) === 'on',
  }))
  const { error } = await sb.from('notification_preferences').upsert(rows, { onConflict: 'user_id,org_id,event_type' })
  if (error) back(`/o/${slug}/notifications`, 'error', error.message)
  back(`/o/${slug}/notifications`, 'ok', 'Preferences saved.')
}
