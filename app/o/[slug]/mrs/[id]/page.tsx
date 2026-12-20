import Link from 'next/link'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { day, today } from '@/lib/format'
import { ChangeHistory } from '@/components/ChangeHistory'
import { VersionNote } from '@/components/VersionNote'
import { Submit } from '@/components/Submit'
import { updateMr, addMrTerritory, endMrTerritory } from '../actions'

export default async function MrDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/mrs/${id}`)
  requirePerm(ctx, 'mrs.view')
  const manage = can(ctx, 'mrs.manage')
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const { data: m } = await ctx.sb.from('mrs').select('id,code,name,active,joined_on,left_on,version,updated_at').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!m) notFound()
  const [{ data: links }, { data: all }] = await Promise.all([
    ctx.sb.from('mr_territories').select('id,valid_from,valid_to,version,territory:territories(name)').eq('mr_id', id).eq('org_id', ctx.org.id).order('valid_from', { ascending: false }),
    manage ? ctx.sb.from('territories').select('id,name').eq('org_id', ctx.org.id).eq('active', true).order('name').limit(5000) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])
  const t = today()
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/mrs`}>← All MRs</Link></p>
      <h1>{m.name} <span className={m.active ? 'chip green' : 'chip'}>{m.active ? 'Active' : 'Inactive'}</span></h1>
      <p className="sub"><span className="mono">{m.code}</span></p>
      <VersionNote version={m.version} at={m.updated_at} />
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="card">
        <h2>Details</h2>
        {manage ? (
          <form action={updateMr.bind(null, slug)} className="row">
            <input type="hidden" name="id" value={m.id} /><input type="hidden" name="expected_version" value={m.version} />
            <label className="lbl">Name<input className="fld" name="name" required minLength={2} maxLength={120} defaultValue={m.name} /></label>
            <label className="lbl">Joining date<input className="fld" name="joined_on" type="date" defaultValue={m.joined_on ?? ''} /></label>
            <label className="lbl">Leaving date<input className="fld" name="left_on" type="date" defaultValue={m.left_on ?? ''} /></label>
            <label className="lbl">Status<select className="fld" name="active" defaultValue={String(m.active)}><option value="true">Active</option><option value="false">Inactive</option></select></label>
            <Submit className="btn pri auto">Save</Submit>
          </form>
        ) : <p>Joined {m.joined_on ? day(m.joined_on as string) : '—'}{m.left_on ? ` · left ${day(m.left_on as string)}` : ''}</p>}
        <p className="sub">An MR is never deleted, only made inactive, so past sales keep their MR.</p>
      </div>

      <div className="card scroll">
        <h2>Territories</h2>
        {!links?.length ? <div className="empty">No territories yet.</div> : (
          <table>
            <thead><tr><th>Territory</th><th>From</th><th>To</th><th /></tr></thead>
            <tbody>
              {links.map(l => {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const name = (l as any).territory?.name as string | undefined
                const ended = !!l.valid_to && (l.valid_to as string) < t
                return (
                  <tr key={l.id}>
                    <td>{name ?? '—'}</td><td>{day(l.valid_from as string)}</td><td>{l.valid_to ? day(l.valid_to as string) : <span className="chip green">Current</span>}</td>
                    <td>{manage && !l.valid_to && !ended && (
                      <form action={endMrTerritory.bind(null, slug)} className="row">
                        <input type="hidden" name="id" value={l.id} /><input type="hidden" name="mr_id" value={m.id} /><input type="hidden" name="expected_version" value={l.version} />
                        <input className="fld" name="valid_to" type="date" required defaultValue={t} aria-label="End date" />
                        <Submit className="btn sm">End</Submit>
                      </form>)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        {manage && (
          <form action={addMrTerritory.bind(null, slug)} className="row" style={{ marginTop: 12 }}>
            <input type="hidden" name="mr_id" value={m.id} />
            <label className="lbl">Add territory<select className="fld" name="territory_id" required defaultValue=""><option value="" disabled>{all?.length ? 'Select Territory' : 'No Territory yet'}</option>{all?.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
            <label className="lbl">From<input className="fld" name="valid_from" type="date" required defaultValue={t} /></label>
            <Submit className="btn pri auto">Add</Submit>
          </form>
        )}
        {manage && !all?.length && <p className="muted">Add the list first under <Link href={`/o/${slug}/territories`}>Territories</Link>.</p>}
      </div>
      <ChangeHistory sb={ctx.sb} orgId={ctx.org.id} entity="mrs" id={m.id} />
    </main>
  )
}
