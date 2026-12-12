import type { Progress } from '@/lib/settlements/progress'

/** Small step tracker for the settlements list: ticks for done steps, an amber dot for the step waiting now, and who it is waiting for. */
export function ApprovalProgress({ p }: { p: Progress }) {
  return (
    <div className="apv">
      <ol className="apv-steps" aria-label="Approval progress">
        {p.steps.map((s, i) => (
          <li key={s.key} className={`apv-step ${s.state}`}>
            <span className="apv-dot" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'bad' ? '✕' : s.state === 'wait' ? '•' : ''}</span>
            <span className="apv-lbl">{s.label}<span className="sr-only"> — {s.state === 'done' ? 'done' : s.state === 'wait' ? 'waiting now' : s.state === 'bad' ? 'not confirmed' : 'not reached yet'}</span></span>
            {i < p.steps.length - 1 && <span className="apv-line" aria-hidden="true" />}
          </li>
        ))}
      </ol>
      <div className={`apv-msg ${p.tone}`}>{p.message}</div>
    </div>
  )
}
