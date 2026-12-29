import { APP_NAME } from '@/lib/brand'
import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import './globals.css'
import { Toaster } from '@/components/Toaster'
import { NavProgress } from '@/components/NavProgress'
import { Suspense } from 'react'

export const metadata: Metadata = { title: { default: APP_NAME, template: `%s · ${APP_NAME}` }, description: 'Doctor business calculation and settlement for pharmaceutical companies', robots: { index: false, follow: false } }

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' }

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await headers()   // forces dynamic rendering so the per-request CSP nonce is applied
  return <html lang="en"><body><Suspense fallback={null}><NavProgress /></Suspense>{children}<Toaster /></body></html>
}
