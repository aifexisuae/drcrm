import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { Submit } from '@/components/Submit'
import { people, nameOf } from '@/lib/members'
import { LocalTime } from '@/components/LocalTime'
import { AGENT_CATALOGUE } from '@/lib/agents/catalogue'
import Link from 'next/link'
import { GUIDES } from '@/lib/agents/guides'
import { saveAgentSettings, replyToAgent, decideDraft } from './actions'

const CHIP: Record<string, string> = { open: 'chip blue', running: 'chip blue', awaiting_evidence: 'chip amber', awaiting_approval: 'chip amber', escalated: 'chip red', resolved: 'chip green' }
const LABEL: Record<string, string> = { open: 'Queued', running: 'Working', awaiting_evidence: 'Waiting for evidence', awaiting_approval: 'Waiting for approval', escalated: 'Needs a person', resolved: 'Resolved' }

export default async function Agents({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const spx = await searchParams
  const f = flash(spx)
  const tab = AGENT_CATALOGUE.some(a => a.key === spx.tab && a.available) ? spx.tab : 'overview'
  const ctx = await loadOrg(slug, `/o/${slug}/agents`)
  requirePerm(ctx, 'agents.view')
  const manage = can(ctx, 'agents.manage')
  const team = await people(ctx)
  const [{ data: settings }, { data: cases }] = await Promise.all([
    ctx.sb.from('agent_settings').select('agent,enabled,mode,max_steps,max_tokens,max_seconds,max_followups,owner_user_id').eq('org_id', ctx.org.id),
    ctx.sb.from('agent_cases').select('id,agent,subject_type,subject_id,goal,status,outcome,next_action,awaiting_event,evidence,followups,steps_total,owner_user_id,updated_at').eq('org_id', ctx.org.id).order('updated_at', { ascending: false }).limit(50),
  ])
  const { data: drafts } = await ctx.sb.from('followup_drafts').select('id,expected_id,distributor_id,kind,subject,body,status,created_at').eq('org_id', ctx.org.id).order('created_at', { ascending: false }).limit(20)
  const { data: dnames } = (drafts ?? []).length ? await ctx.sb.from('distributors').select('id,name').eq('org_id', ctx.org.id).in('id', [...new Set((drafts ?? []).map(d => d.distributor_id))]) : { data: [] as { id: string; name: string }[] }
  const ids = (cases ?? []).map(c => c.id)
  const { data: steps } = ids.length ? await ctx.sb.from('agent_steps').select('case_id,seq,kind,tool,ok,summary,tokens,created_at').in('case_id', ids).order('seq') : { data: [] as { case_id: string; seq: number; kind: string; tool: string | null; ok: boolean; summary: string; tokens: number; created_at: string }[] }
  const set = new Map((settings ?? []).map(s => [s.agent, s]))
  const caseTokens = (id: string) => (steps ?? []).filter(s => s.case_id === id).reduce((n, s) => n + (s.tokens ?? 0), 0)
  const usage = AGENT_CATALOGUE.filter(a => a.available).map(a => {
    const mine = (cases ?? []).filter(c => c.agent === a.key)
    return { key: a.key, title: a.title, cases: mine.length, open: mine.filter(c => !['resolved'].includes(c.status)).length, tokens: mine.reduce((n, c) => n + caseTokens(c.id), 0) }
  })
  const title = (k: string) => AGENT_CATALOGUE.find(a => a.key === k)?.title ?? k
  return (
    <main>
      <h1>AI agents</h1>
      <p className="sub">Agents work on one case at a time with a stated goal, use only the tools they are given, and keep every step on record. They start switched off and in preview mode: in preview they propose what they would do, and nothing is changed or sent.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <nav className="ag-tabs" aria-label="AI agents">
        <Link className={tab === 'overview' ? 'on' : ''} href={`/o/${slug}/agents`}>Overview</Link>
        {AGENT_CATALOGUE.filter(a => a.available).map(a => <Link key={a.key} className={tab === a.key ? 'on' : ''} href={`/o/${slug}/agents?tab=${a.key}`}>{a.title}</Link>)}
      </nav>

      {tab !== 'overview' && (() => {
        const g = GUIDES[tab]; const a = AGENT_CATALOGUE.find(x => x.key === tab)!; const s = set.get(tab)
        if (!g) return null
        return (
          <div className="ag-guide">
            <section className="card">
              <header className="ag-head"><div><h3>{a.title}: administrator guide</h3><p className="sub">{g.purpose}</p></div>
                <span className={s?.enabled ? 'chip green' : 'chip'}>{s?.enabled ? (s.mode === 'live' ? 'On · Live' : 'On · Preview') : 'Off'}</span></header>
              <p className="sub">Current settings: {s ? `${s.max_steps} steps, ${s.max_tokens} tokens, ${s.max_seconds} seconds, ${s.max_followups} follow-ups per case.` : 'defaults (6 steps, 20,000 tokens, 120 seconds, 3 follow-ups).'} {manage && <>Change them on the <Link href={`/o/${slug}/agents`}>Overview</Link> tab.</>}</p>
            </section>
            <section className="card"><h3>When it starts</h3><table><thead><tr><th>Trigger</th><th>Who or what</th></tr></thead><tbody>{g.triggers.map((t, i) => <tr key={i}><td>{t.when}</td><td>{t.who}</td></tr>)}</tbody></table></section>
            <section className="card"><h3>How it decides</h3><ol>{g.logic.map((l, i) => <li key={i}>{l}</li>)}</ol></section>
            <section className="card"><h3>Worked example</h3><p><b>Situation:</b> {g.example.situation}</p><ol>{g.example.steps.map((l, i) => <li key={i}>{l}</li>)}</ol><p><b>Result:</b> {g.example.result}</p></section>
            <section className="card"><h3>Set up before switching on</h3><ul>{g.prerequisites.map((l, i) => <li key={i}>{l}</li>)}</ul></section>
            <section className="card"><h3>Settings</h3><table><thead><tr><th>Setting</th><th>What it does</th><th>Advice</th></tr></thead><tbody>{g.settings.map(x => <tr key={x.name}><td><b>{x.name}</b></td><td>{x.effect}</td><td>{x.advice}</td></tr>)}</tbody></table>
              <p><b>Preview mode:</b> {g.preview}</p><p><b>Live mode:</b> {g.live}</p></section>
            <section className="card"><h3>What it will never do</h3><ul>{g.never.map((l, i) => <li key={i}>{l}</li>)}</ul></section>
            <section className="card"><h3>Reviewing its work</h3><ul>{g.reviewing.map((l, i) => <li key={i}>{l}</li>)}</ul></section>
            <section className="card"><h3>If something looks wrong</h3><table><thead><tr><th>Problem</th><th>What to do</th></tr></thead><tbody>{g.trouble.map((t, i) => <tr key={i}><td>{t.problem}</td><td>{t.fix}</td></tr>)}</tbody></table></section>
          </div>
        )
      })()}

      {tab === 'overview' && (<>
      <h2>Agents</h2>
      <div className="ag-list">
      {AGENT_CATALOGUE.map(a => {
        const s = set.get(a.key)
        const state = !a.available ? 'Coming soon' : s?.enabled ? (s.mode === 'live' ? 'On · Live' : 'On · Preview') : 'Off'
        return (
          <section className={`card ag-card${a.available ? '' : ' ag-soon'}`} key={a.key}>
            <header className="ag-head">
              <div>
                <h3>{a.title}</h3>
                <p className="sub">{a.goal}</p>
              </div>
              <span className={a.available ? (s?.enabled ? 'chip green' : 'chip') : 'chip'}>{state}</span>
            </header>
            {a.available && manage && (
              <form action={saveAgentSettings.bind(null, slug, a.key)} className="ag-form">
                <label className="ag-switch"><input type="checkbox" name="enabled" defaultChecked={s?.enabled ?? false} /><span className="ag-track" aria-hidden="true" /><span><b>Switched on</b><small>The agent only works on cases while this is on.</small></span></label>
                <div className="ag-grid">
                  <label className="lbl">Mode
                    <select className="fld" name="mode" defaultValue={s?.mode ?? 'preview'}><option value="preview">Preview — propose only</option><option value="live">Live — may make changes</option></select>
                  </label>
                  <label className="lbl">Owner for stuck cases
                    <select className="fld" name="owner" defaultValue={s?.owner_user_id ?? ''}><option value="">Everyone who manages agents</option>{team.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
                  </label>
                  <label className="lbl">Steps per run<input className="fld" name="max_steps" type="number" min={1} max={25} defaultValue={s?.max_steps ?? 6} /></label>
                  <label className="lbl">Model tokens per run<input className="fld" name="max_tokens" type="number" min={1000} max={200000} defaultValue={s?.max_tokens ?? 20000} /></label>
                  <label className="lbl">Seconds per run<input className="fld" name="max_seconds" type="number" min={10} max={280} defaultValue={s?.max_seconds ?? 120} /></label>
                  <label className="lbl">Follow-ups per case<input className="fld" name="max_followups" type="number" min={0} max={20} defaultValue={s?.max_followups ?? 3} /></label>
                </div>
                <div className="ag-actions"><Submit className="btn pri">Save settings</Submit></div>
              </form>
            )}
          </section>
        )
      })}
      </div>

      {(drafts ?? []).length > 0 && (<>
        <h2>Follow-up drafts</h2>
        <p className="sub">Messages the Statement Follow-up agent prepared. Nothing is sent from here: approve a draft, then copy it and send it yourself.</p>
        {(drafts ?? []).map(d => (
          <section className="card" key={d.id}>
            <header className="ag-head">
              <div><h3>{d.subject}</h3><p className="sub">{(dnames ?? []).find(n => n.id === d.distributor_id)?.name ?? 'Distributor'} · {String(d.kind).replace('_', ' ')} · <LocalTime ts={d.created_at} /></p></div>
              <span className={d.status === 'draft' ? 'chip amber' : d.status === 'approved' ? 'chip green' : 'chip'}>{d.status === 'draft' ? 'Needs approval' : d.status}</span>
            </header>
            <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit', margin: '12px 0' }}>{d.body}</pre>
            {d.status === 'draft' && (
              <div className="row" style={{ gap: 8 }}>
                <form action={decideDraft.bind(null, slug, d.id, 'approved')}><Submit className="btn sm pri">Approve</Submit></form>
                <form action={decideDraft.bind(null, slug, d.id, 'rejected')}><Submit className="btn sm">Reject</Submit></form>
              </div>
            )}
          </section>
        ))}
      </>)}

      {(cases ?? []).length > 0 && (
        <div className="card">
          <h3>Usage on the cases below</h3>
          <p className="sub">Approximate model tokens (the text sent and received). Cost depends on your AI provider; see the AI usage page for spend.</p>
          <table><thead><tr><th>Agent</th><th>Cases</th><th>Not yet resolved</th><th>Approx. tokens</th><th>Per case</th></tr></thead>
            <tbody>{usage.map(u => (<tr key={u.key}><td>{u.title}</td><td>{u.cases}</td><td>{u.open}</td><td>{u.tokens.toLocaleString()}</td><td>{u.cases ? Math.round(u.tokens / u.cases).toLocaleString() : '–'}</td></tr>))}</tbody></table>
        </div>
      )}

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
            <p className="sub">Updated <LocalTime ts={c.updated_at} /> · {c.steps_total} step(s) · {c.followups} follow-up(s) · ~{caseTokens(c.id).toLocaleString()} tokens</p>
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
      </>)}
    </main>
  )
}
