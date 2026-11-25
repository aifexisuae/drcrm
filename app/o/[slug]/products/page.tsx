import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { day, money, today } from '@/lib/format'
import { priceOn } from '@/lib/statements/stocksale'
import { createProduct, addPrice, setProductActive } from './actions'
import { Submit } from '@/components/Submit'
import { TableSearch } from '@/components/TableSearch'

export default async function Products({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/products`)
  requirePerm(ctx, 'products.view')
  const manage = can(ctx, 'products.manage')
  const cur = String(ctx.org.reporting_currency)
  const [{ data: prods }, { data: prices }] = await Promise.all([
    ctx.sb.from('products').select('id,code,name,pack,aliases,active').eq('org_id', ctx.org.id).order('code').limit(5000),
    ctx.sb.from('product_prices').select('product_id,valid_from,nrv,ptr').eq('org_id', ctx.org.id).limit(20000),
  ])
  const pr = (prices ?? []).map(p => ({ product_id: p.product_id, valid_from: p.valid_from as string, nrv: Number(p.nrv), ptr: Number(p.ptr) }))
  const t = today()
  return (
    <main>
      <h1>Products</h1>
      <p className="sub">The product list with NRV and PTR. Stock and sale statements are valued from here. A price change adds a new dated version: past periods keep the price that was in force then.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      {manage && (
        <details className="add">
          <summary className="btn pri">+ Add product</summary>
          <form className="card" action={createProduct.bind(null, slug)}>
            <h2>Add a product</h2>
            <div className="row">
              <label className="lbl">Name<input className="fld" name="name" required minLength={2} /></label>
              <label className="lbl">Code<input className="fld" name="code" placeholder="auto (PR-0001)" /></label>
              <label className="lbl">Pack<input className="fld" name="pack" placeholder="e.g. 100g" /></label>
              <label className="lbl">Other names (separate with ;)<input className="fld" name="aliases" placeholder="as printed on statements" /></label>
            </div>
            <div className="row" style={{ marginTop: 14 }}>
              <label className="lbl">NRV<input className="fld" name="nrv" type="number" step="0.01" min="0" required /></label>
              <label className="lbl">PTR<input className="fld" name="ptr" type="number" step="0.01" min="0" required /></label>
              <label className="lbl">Valid from<input className="fld" name="valid_from" type="date" /></label>
              <Submit className="btn pri auto">Add product</Submit>
            </div>
            <p className="sub">Leave Valid from blank for “always”. Many products at once: use Bulk import, Products and prices.</p>
          </form>
        </details>
      )}
      <div className="card scroll listcard">
        {!prods?.length ? <div className="empty">No products yet.{manage ? ' Add one above or import a price list.' : ''}</div> : (<>
          <TableSearch placeholder="Search product, code, pack or alias" statuses={['active', 'inactive']} />
          <table>
            <thead><tr><th>Product</th><th>Pack</th><th>NRV</th><th>PTR</th><th>In force from</th><th>Status</th>{manage && <th />}</tr></thead>
            <tbody>
              {prods.map(p => {
                const cp = priceOn(pr, p.id, t)
                const count = pr.filter(x => x.product_id === p.id).length
                return (
                  <tr key={p.id} data-status={p.active ? 'active' : 'inactive'}>
                    <td><b>{p.name}</b><br /><small className="mono">{p.code}</small>{(p.aliases ?? []).length ? <><br /><small>{(p.aliases as string[]).join('; ')}</small></> : null}</td>
                    <td>{p.pack ?? <span className="muted">—</span>}</td>
                    <td>{cp ? money(cp.nrv, cur) : <span className="muted">no price yet</span>}</td>
                    <td>{cp ? money(cp.ptr, cur) : <span className="muted">—</span>}</td>
                    <td>{cp ? (cp.valid_from === '2000-01-01' ? 'always' : day(cp.valid_from)) : '—'}{count > 1 ? <><br /><small>{count} versions</small></> : null}</td>
                    <td><span className={p.active ? 'chip green' : 'chip'}>{p.active ? 'Active' : 'Inactive'}</span></td>
                    {manage && (
                      <td className="act">
                        <details className="edit">
                          <summary className="btn sm">Change</summary>
                          <div className="pane">
                            <form action={addPrice.bind(null, slug)}>
                              <input type="hidden" name="product_id" value={p.id} />
                              <label className="lbl">New price valid from<input className="fld" name="valid_from" type="date" required /></label>
                              <label className="lbl">NRV<input className="fld" name="nrv" type="number" step="0.01" min="0" required /></label>
                              <label className="lbl">PTR<input className="fld" name="ptr" type="number" step="0.01" min="0" required /></label>
                              <Submit className="btn pri sm">Add price version</Submit>
                            </form>
                            <form action={setProductActive.bind(null, slug)} style={{ marginTop: 10 }}>
                              <input type="hidden" name="id" value={p.id} /><input type="hidden" name="active" value={String(!p.active)} />
                              <Submit className="btn sm">{p.active ? 'Deactivate' : 'Activate'}</Submit>
                            </form>
                          </div>
                        </details>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table></>
        )}
      </div>
    </main>
  )
}
