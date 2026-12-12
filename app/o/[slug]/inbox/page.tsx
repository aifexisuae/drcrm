import Link from 'next/link'
import { loadOrg, flash } from '@/lib/auth'
import { loadSettings } from '@/lib/workflow'
import { loadInbox, waitingText, waitingDays, type InboxItem } from '@/lib/approvals/inbox'
import { approveCommitment } from '../commitments/actions'
import { approveAdvance } from '../advances/actions'
import { Submit } from '@/components/Submit'
import { KeepScroll } from '@/components/KeepScroll'
import { Suspense } from 'react'

const TINT: Record<string, string> = { Settlements: 'chip blue', Commitments: 'chip', Advances: 'chip green', Mappings: 'chip', Rules: 'chip', Adjustments: 'chip amber' }

export default async function Inbox({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const f = flash(sp)
  const ctx = await loadOrg(slug, `/o/${slug}/inbox`)
  const wf = await loadSettings(ctx.sb, ctx.org.id)
  const all = await loadInbox({ sb: ctx.sb, orgId: ctx.org.id, userId: ctx.user.id, perms: ctx.perms, wf })
  const groups = ['Settlements', 'Commitments', 'Advances', 'Mappings', 'Rules', 'Adjustments'].filter(g => all.some(i => i.group === g))
  const pick = groups.includes(sp.show) ? sp.show : ''
  const items = pick ? all.filter(i => i.group === pick) : all
  const oldest = all[0] ? waitingDays(all[0].since) : 0
  const tab = (g: string) => (g ? `/o/${slug}/inbox?show=${encodeURIComponent(g)}` : `/o/${slug}/inbox`)
  return (
    <main>
      <Suspense fallback={null}><KeepScroll /></Suspense>
      <h1>Approval inbox</h1>
      <p className="sub">Everything waiting for you to act on. An item leaves this list once you have dealt with it.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="inbox-tiles">
        <div className="card"><span className="lbl">Waiting for you</span><b>{all.length}</b></div>
        <div className="card"><span className="lbl">Oldest item</span><b>{all.length ? (oldest < 1 ? 'Today' : `${oldest} day${oldest === 1 ? '' : 's'}`) : 'None'}</b></div>
      </div>
      {groups.length > 0 && (
        <div className="inbox-tabs" role="tablist" aria-label="Filter">
          <Link className={`btn sm ${pick === '' ? 'pri' : ''}`} href={tab('')}>All {all.length}</Link>
          {groups.map(g => <Link key={g} className={`btn sm ${pick === g ? 'pri' : ''}`} href={tab(g)}>{g} {all.filter(i => i.group === g).length}</Link>)}
        </div>
      )}
      <div className="card inbox-list">
        {!items.length ? <div className="empty">Nothing is waiting for you. New approvals appear here and are emailed to you.</div> : items.map(i => <Row key={i.key} i={i} slug={slug} />)}
      </div>
      <p className="sub">Money items (settlements, payments, adjustments) open first, so you see the figures before you approve. Commitments and advances can be approved right here.</p>
    </main>
  )
}

function Row({ i, slug }: { i: InboxItem; slug: string }) {
  const late = waitingDays(i.since) >= 3
  return (
    <div className="inbox-row">
      <div className="inbox-kind"><span className={TINT[i.group] ?? 'chip'}>{i.label}</span></div>
      <div className="inbox-main">
        <b><Link href={`/o/${slug}${i.href}${i.href.includes('?') ? '&' : '?'}from=inbox`}>{i.title}</Link></b>
        <small>{i.detail}</small>
      </div>
      <div className={`inbox-wait${late ? ' late' : ''}`}>{waitingText(i.since)}</div>
      <div className="inbox-act">
        {i.inline === 'commitment' && (
          <form action={approveCommitment.bind(null, slug)} data-keep-scroll>
            <input type="hidden" name="id" value={i.id} /><input type="hidden" name="from" value="inbox" />
            <Submit className="btn sm pri">Approve</Submit>
          </form>
        )}
        {i.inline === 'advance' && (
          <form action={approveAdvance.bind(null, slug)} data-keep-scroll>
            <input type="hidden" name="id" value={i.id} /><input type="hidden" name="from" value="inbox" />
            <Submit className="btn sm pri">Approve</Submit>
          </form>
        )}
        <Link className={`btn sm ${i.inline ? '' : 'pri'}`} href={`/o/${slug}${i.href}${i.href.includes('?') ? '&' : '?'}from=inbox`}>{i.inline ? 'Open' : i.action}</Link>
      </div>
    </div>
  )
}
