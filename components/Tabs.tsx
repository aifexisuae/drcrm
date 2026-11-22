'use client'
import { useState, type ReactNode } from 'react'

/** Simple tabs. Every panel stays mounted (just hidden), so form fields in a hidden tab are still submitted. */
export function Tabs({ tabs, initial = 0 }: { tabs: { label: ReactNode; content: ReactNode }[]; initial?: number }) {
  const [i, setI] = useState(initial)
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
