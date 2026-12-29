import { APP_NAME } from '@/lib/brand'
import { loadOrg, can } from '@/lib/auth'
import { NAV } from '@/lib/permissions'
import { NavLink } from '@/components/NavLink'
import Link from 'next/link'
import { Bell } from '@/components/Bell'
import { NavToggle } from '@/components/NavToggle'
import { AssistantPanel } from '@/components/AssistantPanel'
import { signOut } from '@/app/login/actions'
import { Suspense } from 'react'
import { myTheme } from '@/lib/ui/prefs'
import type { OrgCtx } from '@/lib/auth'

/** Notifications load after the page frame is already on screen. */
async function BellLoader({ ctx, slug }: { ctx: OrgCtx; slug: string }) {
  const { data: notes } = await ctx.sb.from('notifications').select('id,title,body,link,severity,read_at,created_at')
    .eq('user_id', ctx.user.id).eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(30)
  return <Bell userId={ctx.user.id} slug={slug} initial={notes ?? []} />
}
import { Submit } from '@/components/Submit'
import { BackButton, ExportPdfButton } from '@/components/PageTools'
import { Heartbeat } from '@/components/Heartbeat'
import { InboxBadge } from '@/components/InboxBadge'

export default async function OrgLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}`)
  const initial = (Array.from(ctx.org.name as string).find(c => /[\p{L}\p{N}]/u.test(c)) ?? 'N').toUpperCase()
  const theme = await myTheme(ctx.sb, ctx.user.id)
  const groups = [...new Set(NAV.map(n => n.group))]
  return (
    <div className="shell" data-theme={theme} style={{ '--org-initial': JSON.stringify(initial) } as React.CSSProperties}>
      <aside className="side" id="sidenav">
        <div className="brand"><b>{APP_NAME}</b><span>{ctx.org.name}</span></div>
        {groups.map(g => (
          <div key={g}>
            <div className="grp">{g}</div>
            {NAV.filter(n => n.group === g && can(ctx, n.perm)).map(n => <NavLink key={n.href} href={`/o/${slug}${n.href}`}>{n.label}{n.href === '/inbox' && <Suspense fallback={null}><InboxBadge ctx={ctx} /></Suspense>}</NavLink>)}
          </div>
        ))}
      </aside>
      <div className="content">
        <div className="top">
          <div><NavToggle /><BackButton slug={slug} /><strong>{ctx.org.name}</strong> <span className="chip">{ctx.roleName}</span></div>
          <div className="sp">
            <ExportPdfButton />
            {can(ctx, 'ai.use') && <AssistantPanel slug={slug} demo={can(ctx, 'demo.view')} />}
            <Suspense fallback={<span className="btn" aria-hidden="true">Notifications</span>}><BellLoader ctx={ctx} slug={slug} /></Suspense>
            <Link className="me" href={`/o/${slug}/settings`} title={ctx.user.email ?? 'My settings'}><span className="avatar">{(ctx.user.email ?? '?').slice(0, 1).toUpperCase()}</span><span>My settings</span></Link>
            <form action={signOut}><Submit className="btn">Sign out</Submit></form>
          </div>
        </div>
        {ctx.org.status === 'suspended' && <div className="flash error" role="alert">This organisation is suspended. Contact your platform administrator.</div>}
        <Heartbeat slug={slug} />
        {children}
      </div>
    </div>
  )
}
