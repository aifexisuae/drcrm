'use client'
import { useState, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'

/** Simple tabs. Every panel stays mounted (just hidden), so form fields in a hidden tab are still submitted. */
/** A tab with an `id` can be opened by `?tab=<id>` in the address, so a button that reloads the page can return to the tab it was pressed in. */
export function Tabs({ tabs, initial = 0 }: { tabs: { id?: string; label: ReactNode; content: ReactNode }[]; initial?: number }) {
  const want = useSearchParams().get('tab')
  const asked = want ? tabs.findIndex(t => t.id === want) : -1
  const [i, setI] = useState(asked >= 0 ? asked : initial)
  return (
    <div className="tabset">
      <div className="tabbar" role="tablist">
        {tabs.map((t, n) => (
          <button key={n} type="button" role="tab" aria-selected={n === i} className={n === i ? 'on' : ''} onClick={() => setI(n)}>{t.label}</button>
        ))}
      </div>
      {tabs.map((t, n) => <div key={n} role="tabpanel" hidden={n !== i}>{t.content}</div>)}
    </div>
  )
}
