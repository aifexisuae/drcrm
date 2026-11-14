import { NextResponse } from 'next/server'
import { z } from 'zod'
import { loadOrg } from '@/lib/auth'
import { assist } from '@/lib/ai/assistant'

export const maxDuration = 60

const Body = z.object({
  slug: z.string().min(1).max(80),
  mode: z.enum(['chat', 'explain', 'match', 'reminder', 'summary']),
  question: z.string().max(1000).optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(4000) })).max(20).optional(),
  id: z.string().uuid().optional(),
  month: z.string().max(7).optional(),
})

/**
 * One endpoint for the chat panel and the in-page AI buttons. Authorisation is the signed-in user's own session:
 * loadOrg applies row-level security, assist() re-checks ai.use, and every lookup runs through that same session.
 */
export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 })
  const { slug, ...input } = parsed.data
  const ctx = await loadOrg(slug, `/o/${slug}`)
  try {
    const r = await assist(ctx, input)
    return NextResponse.json(r, { status: r.ok ? 200 : r.error?.startsWith('Too many') ? 429 : 400 })
  } catch (e) {
    console.error('assistant failed', e)
    return NextResponse.json({ ok: false, error: 'The assistant hit a problem. Please try again.' }, { status: 500 })
  }
}
