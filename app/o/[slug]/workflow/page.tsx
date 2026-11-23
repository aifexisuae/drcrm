import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { loadSettings } from '@/lib/workflow'
import { Submit } from '@/components/Submit'
import { saveWorkflow, resetWorkflow } from './actions'
import { WorkflowForm } from './WorkflowForm'

export default async function Workflow({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/workflow`)
  requirePerm(ctx, 'workflow.view')
  const manage = can(ctx, 'workflow.manage')
  const [settings, { data: roles }] = await Promise.all([
    loadSettings(ctx.sb, ctx.org.id),
    ctx.sb.from('roles').select('id,name').eq('org_id', ctx.org.id).order('name'),
  ])
  return (
    <main>
      <h1>Approval workflow</h1>
      <p className="sub">Choose, for each step, whether a second person must check it, how many approvals it needs, which role may approve, and the amount above which the check applies. Changes apply to future approvals and are written to the audit log.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <WorkflowForm initial={settings} roles={roles ?? []} currency={ctx.org.reporting_currency} canManage={manage} action={saveWorkflow.bind(null, slug)} />
      {manage && <form action={resetWorkflow.bind(null, slug)} style={{ marginTop: 12 }}><Submit className="btn sm">Reset to standard defaults</Submit></form>}
    </main>
  )
}
