'use server'
import { loadOrg } from '@/lib/auth'

/** Heartbeat: marks the signed-in person as active. The database keeps at most one write a minute and only ever touches their own row. */
export async function ping(slug: string) {
  const { sb } = await loadOrg(slug, `/o/${slug}`)
  await sb.rpc('touch_presence')
}
