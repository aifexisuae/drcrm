/** Decides in advance which chemists need a person. A clear best match is accepted, a chemist nobody resembles is rejected, and of the doubtful ones only the few that carry
 *  most of the money are left for a person (biggest first); the small tail is parked (rejected, its lines stay in Exceptions). Nothing is written: these are only the starting choices. */
export type TriageRow = { raw: string; value: number; candidates: { strong?: boolean }[] }
export type Triage = {
  decision: Map<string, 'accepted' | 'rejected' | 'pending'>
  tail: Set<string>
  stats: { total: number; accepted: number; noCandidate: number; tail: number; needYou: number; valueHandled: number; valueTotal: number }
}

export function triage(rows: TriageRow[], opts: { share?: number; max?: number } = {}): Triage {
  const share = opts.share ?? 0.8, max = opts.max ?? 15
  const decision = new Map<string, 'accepted' | 'rejected' | 'pending'>()
  const tail = new Set<string>()
  const doubtful: TriageRow[] = []
  let accepted = 0, noCandidate = 0
  for (const r of rows) {
    if (r.candidates[0]?.strong) { decision.set(r.raw, 'accepted'); accepted++ }
    else if (!r.candidates.length) { decision.set(r.raw, 'rejected'); noCandidate++ }
    else doubtful.push(r)
  }
  doubtful.sort((a, b) => b.value - a.value)
  const doubtValue = doubtful.reduce((s, r) => s + Math.max(0, r.value), 0)
  let cum = 0, needYou = 0
  for (const r of doubtful) {
    if (cum < doubtValue * share && needYou < max) { decision.set(r.raw, 'pending'); cum += Math.max(0, r.value); needYou++ }
    else { decision.set(r.raw, 'rejected'); tail.add(r.raw) }
  }
  const valueTotal = rows.reduce((s, r) => s + Math.max(0, r.value), 0)
  const valuePending = doubtful.filter(r => decision.get(r.raw) === 'pending').reduce((s, r) => s + Math.max(0, r.value), 0)
  return { decision, tail, stats: { total: rows.length, accepted, noCandidate, tail: tail.size, needYou, valueHandled: valueTotal - valuePending, valueTotal } }
}
