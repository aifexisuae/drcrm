import { parseNote } from '@/lib/reasonNote'

export function ReasonNote({ reason }: { reason: string | null | undefined }) {
  if (!reason) return <span className="muted">—</span>
  const n = parseNote(reason)
  if (!n) return <>{reason}</>
  return (
    <div className="rnote">
      <p><b>{n.title}.</b> {n.intro}</p>
      <table className="mini">
        <thead><tr><th>On the statement</th><th>Closest product in your list</th><th>Match</th></tr></thead>
        <tbody>
          {n.rows.map(r => (
            <tr key={r.item}>
              <td>{r.item}</td>
              <td>{r.match ?? <span className="muted">No close match</span>}</td>
              <td title={r.detail}>{r.pct != null ? <span className={r.pct >= 85 ? 'chip green' : 'chip amber'}>{r.pct}%</span> : <span className="muted">—</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {n.tail.map(t => <p key={t}>{t}</p>)}
      <p className="muted"><b>What to do:</b> add each statement name as an alias on the matching product (or add the product under Products), then extract again. Or tick “Leave out products that are not in my product list” when extracting.</p>
    </div>
  )
}
