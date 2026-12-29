'use client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { AgentLive } from '@/components/AgentLive'
import { ReasonNote } from '@/components/ReasonNote'
import { parseNote } from '@/lib/reasonNote'

type Dist = { id: string; name: string }
type Result = { status: string; reason: string | null; fileId: string | null }
type Msg = { id: number; from: 'bot' | 'me'; body: ReactNode }

/**
 * A guided, conversational way to use the import agent, for someone who has never seen it. The agent "talks": each message ends with the few
 * choices that make sense next, and the person answers by pressing one. Nothing is imported without the person saying so, and every outcome is
 * explained in plain words with the next thing to do.
 */
export function ImportGuide({ slug, dists, sourceId, canUpload, canManage, hasMailbox, autoOn, closeHref }: { closeHref: string; slug: string; dists: Dist[]; sourceId: string; canUpload: boolean; canManage: boolean; hasMailbox: boolean; autoOn: boolean }) {
  // The chosen file is kept here, not read from the input: the input leaves the screen as soon as the conversation moves on.
  const fileRef = useRef<File | null>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [picks, setPicks] = useState<ReactNode>(null)   // the choices under the last message
  const [busy, setBusy] = useState(false)
  const [dist, setDist] = useState('')
  const base = `/o/${slug}`

  const say = (body: ReactNode, from: 'bot' | 'me' = 'bot') => setMsgs(m => [...m, { id: ++seq.current, from, body }])
  const Btn = ({ label, go, pri }: { label: string; go: () => void; pri?: boolean }) => <button type="button" className={'btn sm' + (pri ? ' pri' : '')} onClick={() => { say(label, 'me'); go() }} disabled={busy}>{label}</button>

  function hello() {
    setMsgs([]); setPicks(null)
    say(<>Hi, I am the import agent. I will take you from a distributor’s statement to sales in the app, one step at a time. <b>Nothing is imported unless you say so</b>, and you can start over at any point.</>)
    say('Where is the statement you want to bring in?')
    setPicks(<>
      {canUpload && <Btn pri label="A file on this computer" go={chooseFile} />}
      <Btn label="It arrives by email or in a shared folder" go={email} />
      <Btn label="I am not sure what happens next" go={overview} />
    </>)
  }
  function chooseFile() {
    setPicks(null)
    if (!dists.length) { say(<>Before I can read a statement I need to know your distributors. Add one under <Link href={`${base}/distributors`}>Masters → Distributors</Link>, then come back and press <b>Start over</b>.</>); setPicks(<Btn label="Start over" go={hello} />); return }
    say(<>Good. Choose the file below (CSV, Excel or PDF, up to 4 MB). I will read the distributor and the month from the file myself, so you do not have to type anything.</>)
    setPicks(<input className="fld" style={{ maxWidth: 420 }} type="file" accept=".csv,.xlsx,.xlsm,.pdf,.txt" onChange={e => { const f = e.target.files?.[0]; if (f) { fileRef.current = f; picked(f.name) } }} aria-label="Choose the statement file" />)
  }
  function picked(name: string) {
    say(`I chose ${name}`, 'me')
    say(<>Got <b>{name}</b>. When you say go, I will store it, read it and extract the lines. This takes from a few seconds to a couple of minutes for a big PDF. Ready?</>)
    setPicks(<><Btn pri label="Yes, run it" go={() => run('')} /><Btn label="Choose a different file" go={chooseFile} /></>)
  }
  async function run(distributorId: string) {
    const file = fileRef.current
    if (!file) { say('I lost the file. Please choose it again.'); chooseFile(); return }
    setPicks(null); setBusy(true)
    // Note which files the agent already has, so the live view follows only the one about to be uploaded.
    const before: string[] = await fetch(`/api/agent/trace?source=${sourceId}`, { cache: 'no-store' }).then(r => r.json()).then(j => (j.items ?? []).map((i: { id: string }) => i.id)).catch(() => [])
    say(<>Working on it. This is what I am doing right now:<div style={{ marginTop: 10 }}><AgentLive sourceId={sourceId} ignore={before} /></div></>)
    const fd = new FormData()
    fd.set('file', file); fd.set('slug', slug); fd.set('distributor_id', distributorId)
    let res: Result | null = null, error = ''
    try {
      const r = await fetch('/api/agent/upload', { method: 'POST', body: fd })
      const j = await r.json()
      if (!r.ok) error = j.error ?? 'The upload failed.'; else res = j
    } catch { error = 'The upload could not be sent. Check your connection.' }
    setBusy(false)
    if (error || !res) { say(<>That did not work: {error}</>); setPicks(<><Btn pri label="Try again" go={() => run(distributorId)} /><Btn label="Start over" go={hello} /></>); return }
    outcome(res)
  }
  function outcome(r: Result) {
    const open = r.fileId ? <Link className="btn sm pri" href={`${base}/statements/${r.fileId}`}>Open the statement</Link> : null
    if (r.status === 'extracted') {
      say(<>Done. I stored the statement and extracted its lines. {r.reason ?? ''} <b>What you do next:</b> open the statement. If some products or chemists were not recognised you will see a <b>Match review</b>: confirm what I suggest there, press <b>Apply accepted matches</b>, then extract again. Sales then appear in the Sales ledger.</>)
      setPicks(<>{open}<Btn label="Bring in another file" go={chooseFile} /><Btn label="What happens after that?" go={overview} /></>)
    } else if (r.status === 'duplicate') {
      say('I have seen this exact file before, so I did not import it again. Nothing was counted twice.')
      setPicks(<>{open}<Btn label="Choose a different file" go={chooseFile} /></>)
    } else if (r.status === 'needs_review' && !r.fileId && /distributor/i.test(r.reason ?? '')) {
      say(<>I could not tell which distributor this file is from. Which one is it? I will remember the name printed on the statement only if you add it as an alias of the distributor.</>)
      setPicks(<><select className="fld" style={{ maxWidth: 320 }} value={dist} onChange={e => setDist(e.target.value)} aria-label="Distributor"><option value="">Choose the distributor…</option>{dists.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select><button type="button" className="btn sm pri" disabled={!dist} onClick={() => { say(`It is ${dists.find(d => d.id === dist)?.name ?? 'that one'}`, 'me'); run(dist) }}>Run again with this distributor</button></>)
    } else if (r.status === 'needs_review') {
      say(parseNote(r.reason) ? <>I stopped because a person needs to look at this one.<div style={{ marginTop: 10 }}><ReasonNote reason={r.reason} /></div></> : <>I stopped because it needs a person to look at it: {r.reason ?? 'something was not clear.'} Nothing wrong was imported.</>)
      setPicks(<>{open}<Btn label="Choose a different file" go={chooseFile} /></>)
    } else if (r.status === 'failed') {
      say(<>I could not finish: {r.reason ?? 'unknown problem.'} Nothing was imported.</>)
      setPicks(<><Btn pri label="Try again" go={chooseFile} /><Btn label="Start over" go={hello} /></>)
    } else {
      say(<>I stored the file safely. {r.reason ?? ''} Open it to read and extract the lines.</>)
      setPicks(<>{open}<Btn label="Bring in another file" go={chooseFile} /></>)
    }
  }
  function email() {
    setPicks(null)
    say(<>The agent can check a mailbox or a folder for you every day, so statements come in without anyone uploading them. {hasMailbox ? <>A mailbox is already set up and the automatic check is <b>{autoOn ? 'on' : 'off'}</b>.</> : <>No mailbox is set up yet.</>}</>)
    say(canManage ? <>To set it up: open <b>Setup → Mailboxes and rules</b>, add the mailbox, then add a rule saying which sender or file name belongs to which distributor. I read the rest from the file.</> : <>Setting it up needs an administrator: ask them for <b>Setup → Mailboxes and rules</b> on this page.</>)
    setPicks(<>{canManage && <Link className="btn sm pri" href={`${base}/agent?setup=sources`}>Open Mailboxes and rules</Link>}{canUpload && <Btn label="Upload a file now instead" go={chooseFile} />}<Btn label="What happens after a statement comes in?" go={overview} /></>)
  }
  function overview() {
    setPicks(null)
    say(<>Here is the whole path, in plain words:<ol style={{ margin: '8px 0 0 18px' }}>
      <li><b>Bring in the statement.</b> Upload it, or let the agent pick it up from email. I read the distributor and the month from the file.</li>
      <li><b>Match review.</b> I match each chemist and product to your master data and show you what I am unsure of. You Accept or Reject, then press Apply.</li>
      <li><b>Sales ledger.</b> Every line is saved in one of four groups: A counts for a doctor’s commission, B has a chemist but no doctor, C is a chemist not in your master, D is a product not in your list.</li>
      <li><b>Settlement.</b> Group A is calculated per doctor, checked by the ASM and MR, then approved and paid.</li></ol></>)
    setPicks(<>{canUpload && <Btn pri label="Let’s bring in a file" go={chooseFile} />}<Btn label="Start over" go={hello} /></>)
  }

  useEffect(() => { hello() }, [])   // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the newest message in view by scrolling the chat box itself, never the page.
  useEffect(() => { const c = chatRef.current; if (c) c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' }) }, [msgs, picks])

  return (
    <section className="card guide" aria-label="Guided import">
      <div className="seg-head"><h2>Guided import</h2><span style={{ display: 'flex', gap: 8 }}><button type="button" className="btn sm" onClick={hello} disabled={busy}>Start over</button><Link className="btn sm" href={closeHref}>Hide the guide</Link></span></div>
      <div className="gchat" ref={chatRef} aria-live="polite">
        {msgs.map(m => <div key={m.id} className={'gmsg ' + m.from}>{m.body}</div>)}
        {picks && <div className="gpicks">{picks}</div>}
      </div>
    </section>
  )
}
