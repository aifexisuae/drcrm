import Link from 'next/link'
import { ChangeHistory } from '@/components/ChangeHistory'
import { MrLinks } from '@/components/MrLinks'
import { VersionNote } from '@/components/VersionNote'
import { notFound } from 'next/navigation'
import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { day, money, today } from '@/lib/format'
import { addPrice, setProductActive } from '../actions'
import { Submit } from '@/components/Submit'

export default async function ProductDetail({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug, id } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/products/${id}`)
  requirePerm(ctx, 'products.view')
  const manage = can(ctx, 'products.manage')
  const cur = String(ctx.org.reporting_currency)
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const { data: p } = await ctx.sb.from('products').select('id,code,name,pack,aliases,active,version,updated_at').eq('id', id).eq('org_id', ctx.org.id).maybeSingle()
  if (!p) notFound()
  const { data: prices } = await ctx.sb.from('product_prices').select('valid_from,nrv,ptr,created_at').eq('product_id', id).eq('org_id', ctx.org.id).order('valid_from', { ascending: false })
  const t = today()
  const rows = prices ?? []
  const inForce = rows.find(r => (r.valid_from as string) <= t)
  return (
    <main>
      <p className="sub"><Link href={`/o/${slug}/products`}>← All products</Link></p>
      <h1>{p.name} <span className={p.active ? 'chip green' : 'chip'}>{p.active ? 'Active' : 'Inactive'}</span></h1>
      <p className="sub"><span className="mono">{p.code}</span>{p.pack ? ` · ${p.pack}` : ''}{(p.aliases ?? []).length ? ` · also printed as ${(p.aliases as string[]).join('; ')}` : ''}</p>
      <VersionNote version={p.version} at={p.updated_at} />
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}

      <div className="card">
        <h2>Price</h2>
        {inForce ? <p>NRV <b>{money(Number(inForce.nrv), cur)}</b> · PTR <b>{money(Number(inForce.ptr), cur)}</b> · in force from {inForce.valid_from === '2000-01-01' ? 'always' : day(inForce.valid_from as string)}</p> : <p className="muted">No price in force yet.</p>}
        {manage && (
          <form action={addPrice.bind(null, slug)} className="row" style={{ marginTop: 12 }}>
            <input type="hidden" name="product_id" value={p.id} /><input type="hidden" name="from" value="detail" />
            <label className="lbl">New price valid from<input className="fld" name="valid_from" type="date" required /></label>
            <label className="lbl">NRV<input className="fld" name="nrv" type="number" step="0.01" min="0" required defaultValue={inForce ? Number(inForce.nrv) : undefined} /></label>
            <label className="lbl">PTR<input className="fld" name="ptr" type="number" step="0.01" min="0" required defaultValue={inForce ? Number(inForce.ptr) : undefined} /></label>
            <Submit className="btn pri auto">Save new price</Submit>
          </form>
        )}
        <p className="sub">A price change adds a new dated version. Past periods keep the price that was in force then.</p>
      </div>

      <div className="card scroll">
        <h2>Price history</h2>
        {!rows.length ? <div className="empty">No prices yet.</div> : (
          <table>
            <thead><tr><th>Valid from</th><th>NRV</th><th>PTR</th><th /></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.valid_from as string}>
                  <td>{r.valid_from === '2000-01-01' ? 'always' : day(r.valid_from as string)}</td>
                  <td>{money(Number(r.nrv), cur)}</td><td>{money(Number(r.ptr), cur)}</td>
                  <td>{r === inForce ? <span className="chip green">In force</span> : (r.valid_from as string) > t ? <span className="chip amber">Upcoming</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {manage && (
        <form action={setProductActive.bind(null, slug)}>
          <input type="hidden" name="id" value={p.id} /><input type="hidden" name="from" value="detail" /><input type="hidden" name="expected_version" value={p.version} /><input type="hidden" name="active" value={String(!p.active)} />
          <Submit className="btn">{p.active ? 'Deactivate product' : 'Activate product'}</Submit>
        </form>
      )}
      <MrLinks sb={ctx.sb} orgId={ctx.org.id} slug={slug} kind="product" ownerId={p.id} manage={manage} />
      <ChangeHistory sb={ctx.sb} orgId={ctx.org.id} entity="products" id={p.id} />
    </main>
  )
}
