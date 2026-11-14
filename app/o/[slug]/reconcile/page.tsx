import { loadOrg, requirePerm } from '@/lib/auth'
import ReconcileForm from './form'
import { monthOf } from '@/lib/statements/productwise'
import { today } from '@/lib/format'

export const maxDuration = 60

export default async function Reconcile({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ctx = await loadOrg(slug, `/o/${slug}/reconcile`)
  requirePerm(ctx, 'reports.export')
  const d = new Date(today() + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1)
  const m = monthOf(d.toISOString().slice(0, 10))
  return (
    <main>
      <h1>Reconcile with your own figures</h1>
      <p className="sub">Upload the consolidation your team prepared by hand: one row per doctor, with the Doctor code. The application compares it with its own result for the same period and lists every difference, so the pilot can be judged doctor by doctor.</p>
      <ReconcileForm slug={slug} from={m.from} to={m.to} cur={String(ctx.org.reporting_currency)} />
    </main>
  )
}
