'use client'
import { useEffect, useRef, useState } from 'react'
import { Submit } from '@/components/Submit'

/**
 * "Apply accepted matches", shown at the top of the match review whichever tab is open. It is active only when no product and no chemist is left on Pending
 * (every row is Accepted or Rejected) and at least one is accepted. It reads the radio buttons of its own form, so it follows the person's clicks at once.
 */
export function ApplyMatches({ action, children }: { action: (fd: FormData) => void | Promise<void>; children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [st, setSt] = useState({ pending: 0, accepted: 0 })
  useEffect(() => {
    const form = ref.current?.closest('form')
    if (!form) return
    const read = () => {
      const groups = new Map<string, string>()
      for (const el of Array.from(form.elements)) {
        const r = el as HTMLInputElement
        if (r.type !== 'radio' || !/^(pd|cd)_\d+$/.test(r.name)) continue
        if (!groups.has(r.name)) groups.set(r.name, 'pending')
        if (r.checked) groups.set(r.name, r.value)
      }
      const v = [...groups.values()]
      setSt({ pending: v.filter(x => x === 'pending').length, accepted: v.filter(x => x === 'accepted').length })
    }
    read()
    form.addEventListener('change', read)
    return () => form.removeEventListener('change', read)
  }, [])
  const ok = st.pending === 0 && st.accepted > 0
  const why = st.pending > 0 ? `${st.pending} product/chemist row(s) are still Pending. Accept or Reject every one first (the Accept all / Reject all pending buttons in each tab help).` : st.accepted === 0 ? 'Nothing is accepted yet.' : 'Writes every accepted match to your master data: an accepted product becomes an alias of your product, an accepted chemist gets this distributor\'s code saved. Rejected rows change nothing. Then extract the statement.'
  return <span ref={ref} style={{ display: 'contents' }}><Submit className="btn ok" formAction={action} disabled={!ok} title={why}>{children}</Submit></span>
}
