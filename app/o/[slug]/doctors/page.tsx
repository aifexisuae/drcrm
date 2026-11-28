import Link from 'next/link'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { createDoctor, updateDoctor } from './actions'
import { Avatar, Tag, Who, Stat, ICON, PinIcon } from '@/components/ui'
import { pageAllWaves } from '@/lib/parallel'
import { Submit } from '@/components/Submit'

export default async function Doctors({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/doctors`)
  requirePerm(ctx, 'doctors.view')
  const manage = can(ctx, 'doctors.manage')
  const sp = await searchParams
  const editId = manage && /^[0-9a-f-]{36}$/i.test(sp.edit ?? '') ? sp.edit : ''
  // One page at a time with the search done by the database; the totals are counted, not read row by row.
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const status = sp.status === 'active' || sp.status === 'inactive' ? sp.status : ''
  const COLS = 'id,code,name,specialty,territory,scheme,mr_user_id,mr_name,asm_user_id,active,cleared_till'
  let dq = ctx.sb.from('doctors').select(COLS, { count: 'exact' }).eq('org_id', ctx.org.id)
  if (term) dq = dq.or(`name.ilike.%${term}%,code.ilike.%${term}%,territory.ilike.%${term}%,specialty.ilike.%${term}%`)
  if (status) dq = dq.eq('active', status === 'active')
  const [{ data: docs, count: total }, { count: allCount }, { count: activeCount }, terr, team, edited] = await Promise.all([
    dq.order('code').order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    ctx.sb.from('doctors').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id),
    ctx.sb.from('doctors').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('active', true),
    pageAllWaves<{ territory: string | null }>((a, b) => ctx.sb.from('doctors').select('territory').eq('org_id', ctx.org.id).not('territory', 'is', null).order('id').range(a, b)),
    people(ctx),
    editId ? ctx.sb.from('doctors').select(COLS).eq('org_id', ctx.org.id).eq('id', editId).maybeSingle() : Promise.resolve({ data: null }),
  ])
  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE))
  const link = (p: number) => `/o/${slug}/doctors?${term ? `q=${encodeURIComponent(term)}&` : ''}${status ? `status=${status}&` : ''}page=${p}`
  const picker = (name: string, def?: string | null) => (
    <select className="fld" name={name} defaultValue={def ?? ''} aria-label={name === 'mr_user_id' ? 'Medical representative' : 'Area sales manager'}>
      <option value="">— none —</option>
      {team.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
    </select>
  )
  return (
    <main>
      <h1>Doctors</h1>
      <p className="sub">Doctors in {ctx.org.name}, with the MR and ASM who verify their business. MRs and ASMs only see the doctors assigned to them.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="stats">
        <Stat icon={ICON.doctor} label="Total doctors" value={allCount ?? 0} color="indigo" />
        <Stat icon={ICON.check} label="Active" value={activeCount ?? 0} color="green" />
        <Stat icon={ICON.pin} label="Territories" value={new Set(terr.map(d => d.territory)).size} color="amber" />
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
              <label className="lbl">Territory<input className="fld" name="territory" placeholder="optional" /></label>
              <label className="lbl">Scheme<input className="fld" name="scheme" placeholder="e.g. 10+2" /></label>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <label className="lbl">Medical representative{picker('mr_user_id')}</label>
              <label className="lbl">Area sales manager{picker('asm_user_id')}</label>
              <Submit className="btn pri auto">Add doctor</Submit>
            </div>
          </form>
        </details>
      )}
      {editId && (() => {
        const d = edited.data
        if (!d) return null
        return (
          <form id="edit" className="card" action={updateDoctor.bind(null, slug)}>
            <h2>Edit {d.name} <small className="mono">{d.code}</small></h2>
            <input type="hidden" name="id" value={d.id} />
            <div className="row">
              <label className="lbl">Territory<input className="fld" name="territory" defaultValue={d.territory ?? ''} placeholder="territory" /></label>
              <label className="lbl">Scheme<input className="fld" name="scheme" defaultValue={d.scheme ?? ''} placeholder="e.g. 10+2" /></label>
              <label className="lbl">Medical representative{picker('mr_user_id', d.mr_user_id)}</label>
              <label className="lbl">Area sales manager{picker('asm_user_id', d.asm_user_id)}</label>
              <label className="lbl">Cleared till<input className="fld" type="date" name="cleared_till" defaultValue={d.cleared_till ?? ''} /></label>
              <label className="lbl">Status<select className="fld" name="active" defaultValue={String(d.active)}><option value="true">Active</option><option value="false">Inactive</option></select></label>
            </div>
            <div className="row" style={{ marginTop: 14 }}><Submit className="btn pri auto">Save changes</Submit><Link className="btn" href={`/o/${slug}/doctors`}>Cancel</Link></div>
          </form>
        )
      })()}
      <div className="card listcard">
        <form method="get" className="row" style={{ marginBottom: 12 }}>
          <input className="fld" name="q" defaultValue={term} placeholder="Search name, code, territory or specialty" aria-label="Search doctors" />
          <select className="fld" name="status" defaultValue={status} aria-label="Status"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
          <button className="btn auto" type="submit">Search</button>
          {(term || status) && <Link className="btn auto" href={`/o/${slug}/doctors`}>Clear</Link>}
        </form>
        {!docs?.length ? <div className="empty">{term || status ? 'No doctor matches that search.' : <>No doctors yet.{manage ? ' Add the first one above.' : ''}</>}</div> : (
          <>
            <div className="scroll">
              <table>
                <thead><tr><th>Doctor</th><th>Territory</th><th>Scheme</th><th>MR</th><th>ASM</th><th>Status</th>{manage && <th />}</tr></thead>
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
                      <td>{d.scheme ? <span className="chip">{d.scheme}</span> : <span className="muted">—</span>}</td>
                      <td><Who label={d.mr_user_id ? nameOf(team, d.mr_user_id) : (d.mr_name || nameOf(team, null))} /></td>
                      <td><Who label={nameOf(team, d.asm_user_id)} /></td>
                      <td><span className={d.active ? 'chip green' : 'chip'}>{d.active ? 'Active' : 'Inactive'}</span></td>
                      {manage && <td className="act"><Link className="btn sm" scroll={false} href={`/o/${slug}/doctors?edit=${d.id}#edit`}>Edit</Link></td>}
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
