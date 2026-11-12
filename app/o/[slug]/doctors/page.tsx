import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { createDoctor, updateDoctor } from './actions'

export default async function Doctors({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/doctors`)
  requirePerm(ctx, 'doctors.view')
  const manage = can(ctx, 'doctors.manage')
  const [{ data: docs }, team] = await Promise.all([
    ctx.sb.from('doctors').select('id,code,name,specialty,territory,mr_user_id,asm_user_id,active').eq('org_id', ctx.org.id).order('code'),
    people(ctx),
  ])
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
      {manage && (
        <form className="card" action={createDoctor.bind(null, slug)}>
          <h2>Add a doctor</h2>
          <div className="row">
            <label className="lbl">Name<input className="fld" name="name" required minLength={2} /></label>
            <label className="lbl">Code<input className="fld" name="code" placeholder="auto (DR-0001)" /></label>
            <label className="lbl">Specialty<input className="fld" name="specialty" placeholder="optional" /></label>
            <label className="lbl">Territory<input className="fld" name="territory" placeholder="optional" /></label>
          </div>
          <div className="row" style={{ marginTop: 14 }}>
            <label className="lbl">Medical representative{picker('mr_user_id')}</label>
            <label className="lbl">Area sales manager{picker('asm_user_id')}</label>
            <button className="btn pri auto" type="submit">Add doctor</button>
          </div>
        </form>
      )}
      <div className="card scroll">
        {!docs?.length ? <div className="empty">No doctors yet.{manage ? ' Add the first one above.' : ''}</div> : (
          <table>
            <thead><tr><th>Code</th><th>Doctor</th><th>Territory</th><th>MR</th><th>ASM</th><th>Status</th>{manage && <th />}</tr></thead>
            <tbody>
              {docs.map(d => manage ? (
                <tr key={d.id}>
                  <td className="mono">{d.code}</td>
                  <td>{d.name}{d.specialty ? <><br /><small>{d.specialty}</small></> : null}</td>
                  <td colSpan={5}>
                    <form className="row" action={updateDoctor.bind(null, slug)}>
                      <input type="hidden" name="id" value={d.id} />
                      <input className="fld" name="territory" defaultValue={d.territory ?? ''} placeholder="territory" aria-label="Territory" />
                      {picker('mr_user_id', d.mr_user_id)}
                      {picker('asm_user_id', d.asm_user_id)}
                      <select className="fld" name="active" defaultValue={String(d.active)} aria-label="Status"><option value="true">active</option><option value="false">inactive</option></select>
                      <button className="btn sm auto" type="submit">Save</button>
                    </form>
                  </td>
                </tr>
              ) : (
                <tr key={d.id}>
                  <td className="mono">{d.code}</td>
                  <td>{d.name}{d.specialty ? <><br /><small>{d.specialty}</small></> : null}</td>
                  <td>{d.territory ?? '—'}</td><td>{nameOf(team, d.mr_user_id)}</td><td>{nameOf(team, d.asm_user_id)}</td>
                  <td><span className={d.active ? 'chip green' : 'chip'}>{d.active ? 'active' : 'inactive'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </main>
  )
}
