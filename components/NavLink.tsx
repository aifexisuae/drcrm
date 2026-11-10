'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  const path = usePathname()
  const root = href.split('/').length <= 3
  const on = root ? path === href : path === href || path.startsWith(href + '/')
  return <Link className={on ? 'nav on' : 'nav'} href={href} aria-current={on ? 'page' : undefined}><span className="dot" />{children}</Link>
}
