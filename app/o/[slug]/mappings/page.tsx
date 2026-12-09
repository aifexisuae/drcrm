import Link from 'next/link'
import { loadOrg, requirePerm } from '@/lib/auth'
import { people, nameOf } from '@/lib/members'
import { Stat, ICON } from '@/components/ui'
import { LiveSearch } from '@/components/LiveSearch'
import { chipClass } from '@/lib/format'

const day = (d: string | null) => d ?? '—'

/** Every doctor-chemist link in one list, with both names. Search by either name, code or territory; filter by status. */
export default async function Mappings({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const sp = await searchParams
  const ctx = await loadOrg(slug, `/o/${slug}/mappings`)
  requirePerm(ctx, 'pharmacies.view')
  const PAGE = 50, page = Math.max(0, (Number(sp.page) || 1) - 1)
  const term = String(sp.q ?? '').trim().replace(/[%,()*\\]/g, ' ').slice(0, 80)
  const status = ['approved', 'proposed', 'revoked'].includes(sp.status) ? sp.status : ''
  const cnt = (st?: string) => { let q = ctx.sb.from('doctor_chemist_links').select('id', { count: 'exact', head: true }).eq('org_id', ctx.org.id); if (st) q = q.eq('status', st); return q }
  let q = ctx.sb.from('doctor_chemist_links').select('id,doctor_id,doctor_name,doctor_code,doctor_territory,pharmacy_id,chemist_name,chemist_trading_name,chemist_code,chemist_tax_id,product_name,status,valid_from,valid_to,approved_by,note', { count: 'exact' }).eq('org_id', ctx.org.id)
  // every typed word must match somewhere (doctor or chemist, in any order)
  for (const w of term.split(/\s+/).filter(Boolean).slice(0, 5)) q = q.or(['doctor_name', 'doctor_code', 'doctor_territory', 'chemist_name', 'chemist_trading_name', 'chemist_code', 'chemist_tax_id'].map(c => `${c}.ilike.%${w}%`).join(','))
  if (status) q = q.eq('status', status)
  const [{ data: rows, count: total }, { count: all }, { count: nApproved }, { count: nProposed }, { count: nRevoked }, team] = await Promise.all([
    q.order('doctor_name').order('chemist_name').order('id').range(page * PAGE, page * PAGE + PAGE - 1),
    cnt(), cnt('approved'), cnt('proposed'), cnt('revoked'), people(ctx),
  ])
  const pages = Math.max(1, Math.ceil((total ?? 0) / PAGE))
  const link = (p: number) => `/o/${slug}/mappings?${term ? `q=${encodeURIComponent(term)}&` : ''}${status ? `status=${status}&` : ''}page=${p}`
  return (
    <main>
      <h1>Mappings</h1>
      <p className="sub">Every doctor–chemist link in one list. Business from a chemist counts for a doctor only while an approved link is in effect. Open a doctor or a chemist to propose or approve a link.</p>
      <div className="stats">
        <Stat icon={ICON.check} label="Approved" value={nApproved ?? 0} color="green" />
        <Stat icon={ICON.doctor} label="Awaiting approval" value={nProposed ?? 0} color="amber" />
        <Stat icon={ICON.pin} label="All links" value={all ?? 0} color="indigo" />
        {!!nRevoked && <Stat icon={ICON.doctor} label="Revoked" value={nRevoked} color="indigo" />}
      </div>
      <div className="card listcard">
        <LiveSearch base={`/o/${slug}/mappings`} q={term} placeholder="Search doctor, chemist, code, territory or tax ID" label="Search mappings"
          select={{ name: 'status', value: status, label: 'Status', options: [{ value: '', label: 'All statuses' }, { value: 'approved', label: 'Approved' }, { value: 'proposed', label: 'Awaiting approval' }, { value: 'revoked', label: 'Revoked' }] }} />
        {!rows?.length ? <div className="empty">{term || status ? 'No link matches that search.' : 'No doctor–chemist links yet. Open a chemist and propose one, or use Bulk import with the mappings template.'}</div> : (
          <>
            <div className="scroll">
              <table>
                <thead><tr><th>Doctor</th><th>Chemist</th><th>Products</th><th>Status</th><th>From</th><th>To</th><th>Approved by</th></tr></thead>
                <tbody>
                  {rows.map(m => (
                    <tr key={m.id}>
                      <td><Link href={`/o/${slug}/doctors/${m.doctor_id}`}>{m.doctor_name}</Link><br /><small className="muted">{m.doctor_code}{m.doctor_territory ? ` · ${m.doctor_territory}` : ''}</small></td>
                      <td><Link href={`/o/${slug}/pharmacies/${m.pharmacy_id}`}>{m.chemist_name}</Link><br /><small className="muted">{m.chemist_code}{m.chemist_tax_id ? ` · ${m.chemist_tax_id}` : ''}</small></td>
                      <td>{m.product_name ?? 'All products'}{m.note ? <><br /><small className="muted">{m.note}</small></> : null}</td>
                      <td><span className={chipClass(m.status)}>{m.status}</span></td>
                      <td>{day(m.valid_from)}</td><td>{day(m.valid_to)}</td>
                      <td>{nameOf(team, m.approved_by)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && <p className="sub" style={{ marginTop: 12 }}>Page {page + 1} of {pages} · {total} links {page > 0 && <Link href={link(page)}>← Previous</Link>} {page + 1 < pages && <Link href={link(page + 2)}>Next →</Link>}</p>}
          </>
        )}
      </div>
    </main>
  )
}
