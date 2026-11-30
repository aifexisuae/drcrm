'use client'
import { useEffect, useRef, useState } from 'react'

type Ev = { id: number; stage: string; state: string; message: string | null; data: Record<string, unknown> | null; created_at: string }
type Item = { id: string; filename: string; status: string; updated_at: string }
type Payload = { items: Item[]; item: string | null; events: Ev[] }

const STAGES: [string, string][] = [['receive', 'Receive'], ['rule', 'Rule match'], ['ai', 'AI fallback'], ['store', 'Store file'], ['read', 'Read file'], ['extract', 'Extract lines'], ['match', 'Match'], ['move', 'Move file'], ['result', 'Result']]
const hhmmss = (ts: string) => new Date(ts).toLocaleTimeString('en-GB', { hour12: false })

/** The live process view: polls the stage log of the latest file of a source and lights each stage as the agent works. */
export function AgentLive({ sourceId, ignore }: { sourceId: string; ignore?: string[] }) {
  const [p, setP] = useState<Payload | null>(null)
  const [err, setErr] = useState('')
  const pinned = useRef<string>('')
  const [sel, setSel] = useState('')

  useEffect(() => {
    let stop = false, timer: ReturnType<typeof setTimeout>
    const tick = async () => {
      let next = 8000
      try {
        const r = await fetch(`/api/agent/trace?source=${sourceId}${pinned.current ? `&item=${pinned.current}` : ''}`, { cache: 'no-store' })
        if (!r.ok) throw new Error(r.status === 401 ? 'Sign in again to see the live view.' : 'Could not load the live view.')
        const d = (await r.json()) as Payload
        // With `ignore`, follow only a file that was not there when the person pressed run, so an earlier file is never shown by mistake.
        const fresh = ignore ? d.items.find(i => !ignore.includes(i.id)) : undefined
        if (ignore && !fresh) { if (!stop) setErr(''); next = 800 }
        else if (ignore && fresh && d.item !== fresh.id) { pinned.current = fresh.id; next = 250 }
        else {
          if (!stop) { setP(d); setErr('') }
          const running = d.events.length > 0 && !d.events.some(e => e.stage === 'result')
          next = running ? 1200 : ignore && !d.events.some(e => e.stage === 'result') ? 800 : 6000
        }
      } catch (e) { if (!stop) setErr((e as Error).message) }
      if (!stop && !document.hidden) timer = setTimeout(tick, next)
      else if (!stop) timer = setTimeout(tick, 10000)
    }
    tick()
    return () => { stop = true; clearTimeout(timer) }
  }, [sourceId])

  const choose = (id: string) => { pinned.current = id; setSel(id) }
  void sel

  if (!p) return <div className="empty">{err || (ignore ? 'Starting… the first step appears in a moment.' : 'Loading…')}</div>
  if (!p.item) return <div className="empty">No file has gone through this source yet. When one does, each stage shows here as it happens.</div>
  const cur = p.items.find(i => i.id === p.item)
  const last = (s: string) => [...p.events].reverse().find(e => e.stage === s)
  const num = (s: string, k: string) => Number((last(s)?.data ?? {})[k] ?? 0)
  const tokens = p.events.reduce((n, e) => n + Number((e.data ?? {}).tokens ?? 0), 0)
  const done = p.events.some(e => e.stage === 'result')
  const finished = STAGES.filter(([k]) => { const e = last(k); return e && e.state !== 'running' }).length

  return (
    <div className="live">
      <div className="live-files">
        {p.items.map(i => <button key={i.id} type="button" className={'live-file' + (i.id === p.item ? ' on' : '')} onClick={() => choose(i.id)} title={i.filename}>{i.filename.length > 28 ? i.filename.slice(0, 26) + '…' : i.filename}</button>)}
      </div>
      <div className="live-head"><span className={'live-dot ' + (done ? 'done' : 'run')} />{cur?.filename}<span className="live-sub">{done ? 'finished' : 'working…'}</span></div>
      <div className="live-track"><div style={{ width: `${Math.round((finished / STAGES.length) * 100)}%` }} /></div>
      <div className="live-grid">
        {STAGES.map(([k, label], i) => {
          const e = last(k)
          return (
            <div key={k} className={'live-node ' + (e ? (e.state === 'running' ? 'act' : e.state) : 'wait')}>
              <span className="live-no">{i + 1}</span>
              <b>{label}</b>
              <small>{e ? (e.message || (e.state === 'running' ? 'working…' : e.state)) : 'waiting'}</small>
            </div>
          )
        })}
      </div>
      <div className="live-row">
        <div className="live-log" role="log" aria-live="polite">
          {p.events.map(e => <div key={e.id} className={'lg-' + e.state}><span>{hhmmss(e.created_at)}</span> <em>{e.stage}</em> {e.message || e.state}</div>)}
        </div>
        <div className="live-cnt">
          <div><b>{num('extract', 'lines')}</b><span>lines read</span></div>
          <div><b>{num('match', 'matched')}</b><span>matched</span></div>
          <div><b>{num('match', 'exception')}</b><span>exceptions</span></div>
          <div><b>{num('match', 'floating')}</b><span>floating</span></div>
          <div className="wide"><b>{tokens.toLocaleString()}</b><span>AI tokens used (approx.)</span></div>
        </div>
      </div>
    </div>
  )
}
