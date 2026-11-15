export default function Loading() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr">Loading…</span>
      <div className="skel" style={{ height: 34, width: '32%', marginBottom: 12 }} />
      <div className="skel" style={{ height: 18, width: '55%', marginBottom: 28 }} />
      <div className="kpis sm">{[0, 1, 2, 3].map(i => <div key={i} className="skel" style={{ height: 96 }} />)}</div>
      <div className="skel" style={{ height: 280, marginTop: 8 }} />
    </div>
  )
}
