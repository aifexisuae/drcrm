import Link from 'next/link'
import { requirePlatformAdmin } from '@/lib/auth'
import { signOut } from '@/app/login/actions'

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requirePlatformAdmin()
  return (
    <div className="shell">
      <aside className="side"><div className="brand"><b>Nemus CRM</b><span>Platform console</span></div>
        <div className="grp">Platform</div><Link className="nav on" href="/admin"><span className="dot" />Organisations</Link></aside>
      <div className="content">
        <div className="top"><strong>Global account admin</strong><form action={signOut}><button className="btn" type="submit">Sign out</button></form></div>
        {children}
      </div>
    </div>
  )
}
