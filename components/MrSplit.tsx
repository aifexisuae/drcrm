import Link from 'next/link'
import type { SupabaseClient } from '@supabase/supabase-js'
import { money } from '@/lib/format'

const GROUPS: { key: string; label: string; note: string }[] = [
  { key: 'mr_attributed', label: 'MR-attributed', note: 'Doctor and MR both found. Counts toward MR performance.' },
  { key: 'mr_unallocated', label: 'MR-unallocated', note: 'Doctor found, no MR linked for that product. The doctor is credited; no MR is.' },
  { key: 'shared_chemist', label: 'Shared chemist', note: 'The chemist is mapped to more than one doctor for the product. Left out of MR totals.' },
  { key: 'no_doctor', label: 'Chemist, no doctor', note: 'Floating until a doctor is linked.' },
  { key: 'floating', label: 'Floating', note: 'Chemist not in the chemist master.' },
  { key: 'no_product', label: 'Product not in list', note: 'Left out until the product is added.' },
]

/** Company sales split by who gets the credit. The groups always add up to the whole ledger for the filter. */
export async function MrSplit({ sb, orgId, slug, cur, from, to, dist }: { sb: SupabaseClient; orgId: string; slug: string; cur: string; from: string | null; to: string | null; dist: string | null }) {
  const { data, error } = await sb.rpc('attribution_totals', { p_org: orgId, p_from: from, p_to: to, p_dist: dist })
  if (error) return null
  const by = new Map<string, { lines: number; value: number }>(((data ?? []) as { attribution: string; lines: number | string; value: number | string }[]).map(r => [r.attribution, { lines: Number(r.lines), value: Number(r.value) }]))
  const total = [...by.values()].reduce((n, r) => n + r.value, 0)
  return (
    <div className="card scroll">
      <h2>Who gets the credit</h2>
      <p className="sub">Company sales split into MR-attributed, MR-unallocated and floating. Together they equal the whole ledger. <Link href={`/o/${slug}/floating?tab=mr`}>See the MR-unallocated list</Link></p>
      <table>
        <thead><tr><th>Group</th><th>Lines</th><th>Value</th><th>Share</th></tr></thead>
        <tbody>
          {GROUPS.map(g => { const r = by.get(g.key); return (
            <tr key={g.key}><td><b>{g.label}</b><br /><span className="muted">{g.note}</span></td><td>{(r?.lines ?? 0).toLocaleString()}</td><td>{money(r?.value ?? 0, cur)}</td><td>{total ? `${Math.round(((r?.value ?? 0) / total) * 1000) / 10}%` : '—'}</td></tr>
          ) })}
          <tr><td><b>Company total</b></td><td>{[...by.values()].reduce((n, r) => n + r.lines, 0).toLocaleString()}</td><td><b>{money(total, cur)}</b></td><td>100%</td></tr>
        </tbody>
      </table>
    </div>
  )
}
