import type { Metadata } from 'next'
import { headers } from 'next/headers'
import './globals.css'

export const metadata: Metadata = { title: { default: 'Nemus CRM', template: '%s · Nemus CRM' }, description: 'Doctor business calculation and settlement for pharmaceutical companies', robots: { index: false, follow: false } }

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers()   // forces dynamic rendering so the per-request CSP nonce is applied
  return <html lang="en"><body>{children}</body></html>
}
