'use client'
import { Suspense, useEffect, useState } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

type T = { kind: 'ok' | 'error'; text: string; key: string }

function Inner() {
  const sp = useSearchParams()
  const path = usePathname()
  const [t, setT] = useState<T | null>(null)
  const ok = sp.get('ok'); const error = sp.get('error')
  useEffect(() => {
    const text = error || ok
    if (!text) return
    setT({ kind: error ? 'error' : 'ok', text, key: path + '|' + text })
    const id = setTimeout(() => setT(null), error ? 9000 : 5000)
    return () => clearTimeout(id)
  }, [ok, error, path])
  if (!t) return null
  return (
    <div className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
      <span className="toast-ic" aria-hidden="true">{t.kind === 'ok' ? '✓' : '!'}</span>
      <span className="toast-tx">{t.text}</span>
      <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => setT(null)}>×</button>
    </div>
  )
}
export function Toaster() { return <Suspense fallback={null}><Inner /></Suspense> }
