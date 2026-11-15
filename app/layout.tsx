import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import './globals.css'
import { Toaster } from '@/components/Toaster'

export const metadata: Metadata = { title: { default: 'Nemus CRM', template: '%s · Nemus CRM' }, description: 'Doctor business calculation and settlement for pharmaceutical companies', robots: { index: false, follow: false } }

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' }

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers()   // forces dynamic rendering so the per-request CSP nonce is applied
  return <html lang="en"><body>{children}<Toaster /></body></html>
}
