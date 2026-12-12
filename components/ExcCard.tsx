'use client'
import { useState, type ReactNode } from 'react'

/** An exception card that disappears the moment you press Assign / Exclude / Acknowledge, so the list feels instant while the server saves. */
export function ExcCard({ children }: { children: ReactNode }) {
  const [gone, setGone] = useState(false)
  return (
    <div className="card exc" style={gone ? { display: 'none' } : undefined}
      onSubmitCapture={e => { if ((e.target as HTMLElement).closest('form[data-vanish]')) setGone(true) }}>
      {children}
    </div>
  )
}
