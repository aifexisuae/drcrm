import type { Progress } from '@/lib/settlements/progress'

const WORD = { done: 'done', wait: 'waiting now', bad: 'not confirmed', todo: 'not reached yet' } as const

/** Small pill for the settlements list ("1 of 4 steps" with a mini bar). Opens a timeline: who confirmed each step, when, and who it is waiting for. No script needed (native details). */
export function ApprovalProgress({ p, up }: { p: Progress; up?: boolean }) {
  const total = p.steps.length
  return (
    <details className={`apv${up ? ' up' : ''}`}>
      <summary className={`apv-pill ${p.tone}`}>
        <span className="apv-bar" aria-hidden="true">{p.steps.map(s => <i key={s.key} className={s.state} />)}</span>
        <span>{p.doneCount} of {total} steps</span>
        <span className="apv-caret" aria-hidden="true">▾</span>
      </summary>
      <div className="apv-pop">
        <div className={`apv-msg ${p.tone}`}>{p.message}</div>
        <ol className="apv-tl">
          {p.steps.map(s => (
            <li key={s.key} className={s.state}>
              <span className="apv-dot" aria-hidden="true">{s.state === 'done' ? '✓' : s.state === 'bad' ? '✕' : s.state === 'wait' ? '•' : ''}</span>
              <div><b>{s.label === 'ASM' || s.label === 'MR' ? `${s.label} confirmed` : s.label}</b><span className="sr-only"> — {WORD[s.state]}</span>{s.detail ? <div className="apv-sub">{s.detail}</div> : null}</div>
            </li>
          ))}
        </ol>
      </div>
    </details>
  )
}
