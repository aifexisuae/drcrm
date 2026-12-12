import Link from 'next/link'
import { LocalTime } from '@/components/LocalTime'
import type { Progress } from '@/lib/statements/progress'

/** Six plain stages and the one thing to do next. Read-only; technical detail stays under "Technical details" on the page. */
export function StatementProgress({ p, nextHref }: { p: Progress; nextHref?: string }) {
  const done = p.stages.every(s => s.state === 'done')
  return (
    <section className="card sp" aria-label="Processing progress">
      <div className="sp-head">
        <div><h2>Processing progress</h2><p className="sub" style={{ margin: 0 }}>Where this statement is, and the one thing to do next.</p></div>
        {!done && nextHref && <Link className="btn pri sm" href={nextHref}>{p.next} →</Link>}
        {!done && !nextHref && <span className="chip amber">Next: {p.next}</span>}
        {done && <span className="chip green">Complete</span>}
      </div>
      <ol className="sp-steps">
        {p.stages.map((s, i) => (
          <li key={s.key} className={`sp-step ${s.state}`} aria-current={i === p.currentIndex && !done ? 'step' : undefined}>
            <div className="sp-line"><span className="sp-dot">{s.state === 'done' ? '✓' : s.state === 'failed' ? '!' : s.state === 'warn' ? '!' : i + 1}</span><i /></div>
            <b>{s.label}</b>
            <small>{s.when ? <LocalTime ts={s.when} /> : s.state === 'todo' ? 'Not started' : s.state === 'current' ? 'In progress' : ''}</small>
            {s.who && <small>{s.who}</small>}
            <span className="sp-detail">{s.detail}</span>
            <em>{s.next}</em>
          </li>
        ))}
      </ol>
    </section>
  )
}
