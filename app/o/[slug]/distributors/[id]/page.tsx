import Link from 'next/link'
import { ChangeHistory } from '@/components/ChangeHistory'
import { VersionNote } from '@/components/VersionNote'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { setDistributorActive, setDistributorAliases } from '../actions'
import { Submit } from '@/components/Submit'

export default async function DistributorDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/distributors/${id}`)
  requirePerm(ctx, 'distributors.view')
  const manage = can(ctx, 'distributors.manage')
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const { data: d } = await ctx.sb.from('distributors').select('id,name,country,tax_id_type,tax_id,active,aliases,version,updated_at').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!d) notFound()
  const [{ count: pharmacies }, { count: files }] = await Promise.all([
    ctx.sb.from('pharmacy_distributors').select('pharmacy_id', { count: 'exact', head: true }).eq('distributor_id', id),
    ctx.sb.from('statement_files').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id).eq('distributor_id', id),
  ])
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/distributors`}>← All distributors</Link></p>
      <h1>{d.name} <span className={d.active ? 'chip green' : 'chip'}>{d.active ? 'Active' : 'Inactive'}</span></h1>
      <p className="sub">{d.country}{d.tax_id ? ` · ${d.tax_id_type ?? ''} ${d.tax_id}` : ''} · {pharmacies ?? 0} linked chemists · {files ?? 0} statements</p>
      <VersionNote version={d.version} at={d.updated_at} />
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="card">
        <h2>Other names</h2>
        <p className="sub">Names this distributor prints on its statements, separated with ;</p>
        {manage ? (
          <form action={setDistributorAliases.bind(null, slug)} className="row">
            <input type="hidden" name="id" value={d.id} /><input type="hidden" name="from" value="detail" /><input type="hidden" name="expected_version" value={d.version} />
            <input className="fld" name="aliases" defaultValue={(d.aliases ?? []).join('; ')} placeholder="names printed on statements" aria-label="Other names" />
            <Submit className="btn pri auto">Save</Submit>
          </form>
        ) : <p>{(d.aliases ?? []).join('; ') || '—'}</p>}
      </div>
      {manage && (
        <form action={setDistributorActive.bind(null, slug)}>
          <input type="hidden" name="id" value={d.id} /><input type="hidden" name="from" value="detail" /><input type="hidden" name="expected_version" value={d.version} /><input type="hidden" name="active" value={String(!d.active)} />
          <Submit className="btn">{d.active ? 'Deactivate distributor' : 'Activate distributor'}</Submit>
        </form>
      )}
      <ChangeHistory sb={ctx.sb} orgId={ctx.org.id} entity="distributors" id={d.id} />
    </main>
  )
}
