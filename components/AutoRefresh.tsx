'use client'
import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

/** Re-reads the page every few seconds while something is still working in the background (a statement being processed). Render it only while that is true. */
export function AutoRefresh({ every = 5000 }: { every?: number }) {
  const router = useRouter()
  useEffect(() => { const t = setInterval(() => router.refresh(), every); return () => clearInterval(t) }, [router, every])
  return null
}
