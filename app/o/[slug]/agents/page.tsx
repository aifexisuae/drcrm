import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { Submit } from '@/components/Submit'
import { people, nameOf } from '@/lib/members'
import { LocalTime } from '@/components/LocalTime'
import { AGENT_CATALOGUE } from '@/lib/agents/catalogue'
import { saveAgentSettings, replyToAgent } from './actions'

const CHIP: Record<string, string> = { open: 'chip blue', running: 'chip blue', awaiting_evidence: 'chip amber', awaiting_approval: 'chip amber', escalated: 'chip red', resolved: 'chip green' }
const LABEL: Record<string, string> = { open: 'Queued', running: 'Working', awaiting_evidence: 'Waiting for evidence', awaiting_approval: 'Waiting for approval', escalated: 'Needs a person', resolved: 'Resolved' }

export default async function Agents({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/agents`)
  requirePerm(ctx, 'agents.view')
  const manage = can(ctx, 'agents.manage')
  const team = await people(ctx)
  const [{ data: settings }, { data: cases }] = await Promise.all([
    ctx.sb.from('agent_settings').select('agent,enabled,mode,max_steps,max_tokens,max_seconds,max_followups,owner_user_id').eq('org_id', ctx.org.id),
    ctx.sb.from('agent_cases').select('id,agent,subject_type,subject_id,goal,status,outcome,next_action,awaiting_event,evidence,followups,steps_total,owner_user_id,updated_at').eq('org_id', ctx.org.id).order('updated_at', { ascending: false }).limit(50),
  ])
  const ids = (cases ?? []).map(c => c.id)
  const { data: steps } = ids.length ? await ctx.sb.from('agent_steps').select('case_id,seq,kind,tool,ok,summary,created_at').in('case_id', ids).order('seq') : { data: [] as { case_id: string; seq: number; kind: string; tool: string | null; ok: boolean; summary: string; created_at: string }[] }
  const set = new Map((settings ?? []).map(s => [s.agent, s]))
  const title = (k: string) => AGENT_CATALOGUE.find(a => a.key === k)?.title ?? k
  return (
    <main>
      <h1>AI agents</h1>
      <p className="sub">Agents work on one case at a time with a stated goal, use only the tools they are given, and keep every step on record. They start switched off and in preview mode: in preview they propose what they would do, and nothing is changed or sent.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <h2>Agents</h2>
      {AGENT_CATALOGUE.map(a => {
        const s = set.get(a.key)
        return (
          <div className="card" key={a.key}>
            <h3>{a.title} {a.available ? <span className={s?.enabled ? 'chip green' : 'chip'}>{s?.enabled ? (s.mode === 'live' ? 'On, live' : 'On, preview') : 'Off'}</span> : <span className="chip">Coming in a later release</span>}</h3>
            <p className="sub">{a.goal}</p>
            {a.available && manage && (
              <form action={saveAgentSettings.bind(null, slug, a.key)} className="grid">
                <label><input type="checkbox" name="enabled" defaultChecked={s?.enabled ?? false} /> Switched on</label>
                <label>Mode <select name="mode" defaultValue={s?.mode ?? 'preview'}><option value="preview">Preview (propose only)</option><option value="live">Live (may make changes)</option></select></label>
                <label>Steps per run <input name="max_steps" type="number" min={1} max={25} defaultValue={s?.max_steps ?? 6} /></label>
                <label>Model tokens per run <input name="max_tokens" type="number" min={1000} max={200000} defaultValue={s?.max_tokens ?? 20000} /></label>
                <label>Seconds per run <input name="max_seconds" type="number" min={10} max={280} defaultValue={s?.max_seconds ?? 120} /></label>
                <label>Follow-ups per case <input name="max_followups" type="number" min={0} max={20} defaultValue={s?.max_followups ?? 3} /></label>
                <label>Owner for stuck cases <select name="owner" defaultValue={s?.owner_user_id ?? ''}><option value="">Everyone who manages agents</option>{team.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
                <Submit>Save</Submit>
              </form>
            )}
          </div>
        )
      })}

      <h2>Cases</h2>
      {(cases ?? []).length === 0 ? <div className="card empty">No agent cases yet.</div> : (cases ?? []).map(c => {
        const mine = (steps ?? []).filter(s => s.case_id === c.id)
        const last = mine.filter(s => s.kind === 'tool' && s.ok).slice(-1)[0]
        return (
          <div className="card" key={c.id}>
            <h3>{title(c.agent)} · {c.subject_type} {c.subject_id} <span className={CHIP[c.status] ?? 'chip'}>{LABEL[c.status] ?? c.status}</span></h3>
            <p><b>Goal:</b> {c.goal}</p>
            {c.outcome && <p><b>Latest:</b> {c.outcome}</p>}
            {last && <p><b>Latest evidence:</b> {last.summary} <small>({(c.evidence as unknown[]).length} record(s) on the case)</small></p>}
            {c.next_action && <p><b>Next:</b> {c.next_action}{c.owner_user_id ? <> · owner {nameOf(team, c.owner_user_id)}</> : null}</p>}
            <p className="sub">Updated <LocalTime ts={c.updated_at} /> · {c.steps_total} step(s) · {c.followups} follow-up(s)</p>
            {manage && c.status !== 'resolved' && c.awaiting_event === 'reviewer_reply' && (
              <form action={replyToAgent.bind(null, slug, c.id)} className="row">
                <input name="reply" placeholder="Your answer for the agent" maxLength={2000} required />
                <Submit>Send</Submit>
              </form>
            )}
            {mine.length > 0 && <details><summary>Steps taken ({mine.length})</summary><ol>{mine.map(s => <li key={s.seq}>{s.tool ?? s.kind}{s.ok ? '' : ' (failed)'}: {s.summary}</li>)}</ol></details>}
          </div>
        )
      })}
    </main>
  )
}
