import type { ReactNode } from 'react'
import type { Progress } from '@/lib/settlements/progress'

const WORD = { done: 'done', wait: 'waiting now', bad: 'not confirmed', todo: 'not reached yet' } as const

/** Strip shown under each settlement row: the steps in a line (tick = done, amber dot = waiting now, red cross = not confirmed),
 *  then who it is waiting for. Hover a step for who/when. `children` is the action button, placed at the right end. */
export function ApprovalProgress({ p, children }: { p: Progress; children?: ReactNode }) {
  return (
    <div className="apv">
      <ol className="apv-steps" aria-label="Approval progress">
        {p.steps.map((s, i) => (
          <li key={s.key} className={`apv-step ${s.state}`} title={s.detail || undefined}>
            <span className="apv-dot" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'bad' ? '✕' : s.state === 'wait' ? '•' : ''}</span>
            <span className="apv-lbl">{s.label}<span className="sr-only"> — {WORD[s.state]}</span></span>
            {i < p.steps.length - 1 && <span className="apv-line" aria-hidden="true" />}
          </li>
        ))}
      </ol>
      <div className={`apv-msg ${p.tone}`}>{p.message}</div>
      {children ? <div className="apv-act">{children}</div> : null}
    </div>
  )
}
