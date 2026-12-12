import { loadSettings } from '@/lib/workflow'
import { loadInbox } from '@/lib/approvals/inbox'
import type { OrgCtx } from '@/lib/auth'

/** Red count of what is waiting for this person. Loads after the page frame, so it never slows the page down. */
export async function InboxBadge({ ctx }: { ctx: OrgCtx }) {
  try {
    const wf = await loadSettings(ctx.sb, ctx.org.id)
    const n = (await loadInbox({ sb: ctx.sb, orgId: ctx.org.id, userId: ctx.user.id, perms: ctx.perms, wf })).length
    if (!n) return null
    return <span className="nav-badge" aria-label={`${n} waiting for you`}>{n > 99 ? '99+' : n}</span>
  } catch { return null }
}
