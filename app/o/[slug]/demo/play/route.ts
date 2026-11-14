import { loadOrg, can } from '@/lib/auth'
import { DEMO_HTML } from '@/lib/demo/html'

export const dynamic = 'force-dynamic'

/** The demo page. Same sign-in and role check as the app: only roles holding demo.view receive it. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/demo`)
  if (!can(ctx, 'demo.view')) return new Response('You do not have permission to watch the demo (demo.view).', { status: 403 })
  await ctx.sb.rpc('log_event', { p_org: ctx.org.id, p_action: 'demo.viewed', p_entity: 'demo', p_entity_id: ctx.org.id, p_details: {} })
  return new Response(DEMO_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } })
}
