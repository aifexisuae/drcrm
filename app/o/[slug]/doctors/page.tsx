import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { mrLoginOn } from '@/lib/workflow'
import { people, nameOf } from '@/lib/members'
import { createDoctor } from './actions'
import { Avatar, Tag, Who, Stat, ICON, PinIcon } from '@/components/ui'
import { pageAllWaves } from '@/lib/parallel'
import { Submit } from '@/components/Submit'
import { LiveFilters } from '@/components/LiveFilters'

export default async function Doctors({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/doctors`)
  const mrOn = mrLoginOn(ctx.org)   // the old MR (login) field only shows when MR approval is switched on
  requirePerm(ctx, 'doctors.view')
  const manage = can(ctx, 'doctors.manage')
  const { data: terrRows } = manage ? await ctx.sb.from('territories').select('name').eq('org_id', ctx.org.id).eq('active', true).order('name').limit(5000) : { data: [] as { name: string }[] }
  const { data: hqRows } = manage ? await ctx.sb.from('hq_cities').select('name').eq('org_id', ctx.org.id).eq('active', true).order('name').limit(5000) : { data: [] as { name: string }[] }
  const sp = await searchParams
  // One page at a time with the search done by the database; the totals are counted, not read row by row.
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const status = sp.status === 'active' || sp.status === 'inactive' ? sp.status : ''
  const territory = String(sp.territory ?? '').slice(0, 120)
  const hq = String(sp.hq ?? '').slice(0, 120)
  const COLS = 'id,code,name,specialty,territory,hq,scheme,mr_user_id,mr_name,asm_user_id,active'
  let dq = ctx.sb.from('doctors').select(COLS, { count: 'exact' }).eq('org_id', ctx.org.id)
  for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) dq = dq.or(`name.ilike.%${w}%,code.ilike.%${w}%,territory.ilike.%${w}%,hq.ilike.%${w}%,specialty.ilike.%${w}%`)  // every typed word must match somewhere, in any order
  if (status) dq = dq.eq('active', status === 'active')
  if (territory) dq = dq.eq('territory', territory)
  if (hq) dq = dq.eq('hq', hq)
  const [{ data: docs, count: total }, { count: allCount }, { count: activeCount }, terr, team] = await Promise.all([
    dq.order('code').order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    ctx.sb.from('doctors').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id),
    ctx.sb.from('doctors').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('active', true),
    pageAllWaves<{ territory: string | null; hq: string | null }>((a, b) => ctx.sb.from('doctors').select('territory,hq').eq('org_id', ctx.org.id).order('id').range(a, b)),
    people(ctx),
  ])
  const territories = [...new Set(terr.map(d => d.territory ?? '').filter(t => t.trim()))].sort((a, b) => a.localeCompare(b))
  const hqs = [...new Set(terr.map(d => d.hq ?? '').filter(t => t.trim()))].sort((a, b) => a.localeCompare(b))
  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE))
  const link = (p: number) => `/o/${slug}/doctors?${term ? `q=${encodeURIComponent(term)}&` : ''}${status ? `status=${status}&` : ''}${territory ? `territory=${encodeURIComponent(territory)}&` : ''}${hq ? `hq=${encodeURIComponent(hq)}&` : ''}page=${p}`
  const picker = (name: string, def?: string | null) => (
    <select className="fld" name={name} defaultValue={def ?? ''} aria-label={name === 'mr_user_id' ? 'Medical representative' : 'Area sales manager'}>
      <option value="">— none —</option>
      {team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
    </select>
  )
  return (
    <main>
      <h1>Doctors</h1>
      <p className="sub">Doctors in {ctx.org.name}, with the ASM who verifies their business. ASMs only see the doctors assigned to them.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="stats">
        <Stat icon={ICON.doctor} label="Total doctors" value={allCount ?? 0} color="indigo" />
        <Stat icon={ICON.check} label="Active" value={activeCount ?? 0} color="green" />
        <Stat icon={ICON.pin} label="Areas" value={new Set(terr.map(d => d.territory).filter(Boolean)).size} color="amber" />
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: -4 }}>
        <a className="btn sm" href={`/o/${slug}/doctors/export?${term ? `q=${encodeURIComponent(term)}&` : ''}${status ? `status=${status}&` : ''}${territory ? `territory=${encodeURIComponent(territory)}&` : ''}${hq ? `hq=${encodeURIComponent(hq)}` : ''}`} title="Download the doctors shown (all, or the current search and filters) as a file for Excel">Export{term || status || territory || hq ? ' this list' : ' all'} (CSV)</a>
      </div>
      {manage && (
        <details className="add">
          <summary className="btn pri">+ Add doctor</summary>
          <form className="card" action={createDoctor.bind(null, slug)}>
            <h2>Add a doctor</h2>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required minLength={2} /></label>
              <label className="lbl">Code<input className="fld" name="code" placeholder="auto (DR-0001)" /></label>
              <label className="lbl">Specialty<input className="fld" name="specialty" placeholder="optional" /></label>
              <label className="lbl">Area<select className="fld" name="territory" required defaultValue=""><option value="" disabled>{terrRows?.length ? 'Select Area' : 'No Area yet'}</option>{terrRows?.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}</select>
                {!terrRows?.length && <small className="muted">Add the list first under <Link href={`/o/${slug}/territories`}>Areas</Link>.</small>}</label>
              <label className="lbl">HQ / City
                <select className="fld" name="hq" required defaultValue=""><option value="" disabled>{hqRows?.length ? 'Select HQ / City' : 'No HQ / City yet'}</option>{hqRows?.map(h => <option key={h.name} value={h.name}>{h.name}</option>)}</select>
                {!hqRows?.length && <small className="muted">Add the list first under <Link href={`/o/${slug}/hq`}>HQ / Cities</Link>.</small>}
              </label>
              <label className="lbl">Scheme<input className="fld" name="scheme" placeholder="e.g. 10+2" /></label>
              <label className="lbl">Settlement cycle
                <select className="fld" name="settlement_cycle" defaultValue="monthly"><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option></select>
              </label>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              {mrOn && <label className="lbl">Medical representative (login){picker('mr_user_id')}</label>}
              <label className="lbl">Area sales manager{picker('asm_user_id')}</label>
              <Submit className="btn pri auto">Add doctor</Submit>
            </div>
          </form>
        </details>
      )}
      <div className="card listcard">
        <LiveFilters base={`/o/${slug}/doctors`} q={term} status={status} territory={territory} territories={territories} hq={hq} hqs={hqs} placeholder="Search name, code, territory, HQ or specialty" />
        {!docs?.length ? <div className="empty">{term || status || territory || hq ? 'No doctor matches that search.' : <>No doctors yet.{manage ? ' Add the first one above.' : ''}</>}</div> : (
          <>
            <div className="scroll">
              <table>
                <thead><tr><th>Doctor</th><th>Area</th><th>HQ / City</th><th>Scheme</th>{mrOn && <th>MR</th>}<th>ASM</th><th>Status</th></tr></thead>
                <tbody>
                  {docs.map(d => (
                    <tr key={d.id} data-status={d.active ? 'active' : 'inactive'}>
                      <td>
                        <div className="ent"><Avatar name={d.name} /><div>
                          <div className="ent-n"><Link href={`/o/${slug}/doctors/${d.id}`}>{d.name}</Link></div>
                          <div className="ent-s"><span className="mono">{d.code}</span>{d.specialty ? <Tag>{d.specialty}</Tag> : null}</div>
                        </div></div>
                      </td>
                      <td>{d.territory ? <span className="loc"><PinIcon />{d.territory}</span> : <span className="muted">—</span>}</td>
                      <td>{d.hq ? d.hq : <span className="muted">—</span>}</td>
                      <td>{d.scheme ? <span className="chip">{d.scheme}</span> : <span className="muted">—</span>}</td>
                      {mrOn && <td><Who label={d.mr_user_id ? nameOf(team, d.mr_user_id) : (d.mr_name || nameOf(team, null))} /></td>}
                      <td><Who label={nameOf(team, d.asm_user_id)} /></td>
                      <td><span className={d.active ? 'chip green' : 'chip'}>{d.active ? 'Active' : 'Inactive'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} doctors {page > 0 && <Link href={link(page)}>← Previous</Link>} {page + 1 < pages && <Link href={link(page + 2)}>Next →</Link>}</p>}
          </>
        )}
      </div>
    </main>
  )
}

export const maxDuration = 300
