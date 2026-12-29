import { APP_NAME } from '@/lib/brand'
import { NavLink } from '@/components/NavLink'
import { requirePlatformAdmin } from '@/lib/auth'
import { signOut } from '@/app/login/actions'
import { Submit } from '@/components/Submit'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requirePlatformAdmin()
  return (
    <div className="shell">
      <aside className="side"><div className="brand"><b>{APP_NAME}</b><span>Platform console</span></div>
        <div className="grp">Platform</div>
        <NavLink href="/admin">Organisations</NavLink>
        <NavLink href="/admin/billing">Billing</NavLink>
        <NavLink href="/admin/costs">Cost and margin</NavLink>
        <NavLink href="/admin/demo">Client demo</NavLink></aside>
      <div className="content">
        <div className="top"><strong>Global account admin</strong><form action={signOut}><Submit className="btn">Sign out</Submit></form></div>
        {children}
      </div>
    </div>
  )
}
