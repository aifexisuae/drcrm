import { loadOrg, can, requirePerm, flash } from '@/lib/auth'
import { loadSettings, mrLoginOn } from '@/lib/workflow'
import { Submit } from '@/components/Submit'
import { saveWorkflow, resetWorkflow } from './actions'
import { saveApprovalEmails } from './emails'
import { ZONES } from '@/lib/approvals/zones'
import { DEFAULT_EMAIL_SETTINGS } from '@/lib/approvals/reminders'
import { WorkflowForm } from './WorkflowForm'

export default async function Workflow({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const ctx = await loadOrg(slug, `/o/${slug}/workflow`)
  requirePerm(ctx, 'workflow.view')
  const manage = can(ctx, 'workflow.manage')
  const [settings, { data: roles }, { data: es }] = await Promise.all([
    loadSettings(ctx.sb, ctx.org.id),
    ctx.sb.from('roles').select('id,name').eq('org_id', ctx.org.id).order('name'),
    ctx.sb.from('approval_email_settings').select('*').eq('org_id', ctx.org.id).maybeSingle(),
  ])
  const e = { ...DEFAULT_EMAIL_SETTINGS, ...(es ?? {}) }
  return (
    <main>
      <h1>Approval workflow</h1>
      <p className="sub">Choose, for each step, whether a second person must check it, how many approvals it needs, which role may approve, and the amount above which the check applies. Changes apply to future approvals and are written to the audit log.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <WorkflowForm initial={settings} roles={roles ?? []} currency={ctx.org.reporting_currency} canManage={manage} mrLogin={mrLoginOn(ctx.org)} action={saveWorkflow.bind(null, slug)} />
      <form className="card" style={{ marginTop: 16 }} action={saveApprovalEmails.bind(null, slug)}>
        <h2>Approval emails</h2>
        <p className="sub">When something needs a person&apos;s approval it appears in their Approval inbox. These settings decide what is also sent to them by email. Everyone can switch approval emails off for themselves under My settings.</p>
        <fieldset disabled={!manage} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className="row">
            <label className="lbl"><span><input type="checkbox" name="enabled" defaultChecked={e.enabled} /> Send an email when something needs approval</span></label>
            <label className="lbl">Email style
              <select className="fld" name="style" defaultValue={e.style}><option value="each">One email for each item</option><option value="digest">One daily summary email</option></select></label>
            <label className="lbl">Reminders
              <select className="fld" name="reminders" defaultValue={e.reminder_frequency}><option value="off">Off</option><option value="daily">Daily</option><option value="every_2_days">Every 2 days</option><option value="weekly">Weekly</option></select></label>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <label className="lbl">Stop reminding after
              <select className="fld" name="stop" defaultValue={String(e.stop_after_days)}>{[3, 7, 14, 30].map(n => <option key={n} value={n}>{n} days</option>)}</select></label>
            <label className="lbl">Tell the workflow managers if still waiting after
              <select className="fld" name="escalate" defaultValue={e.escalate_after_days ? String(e.escalate_after_days) : 'off'}><option value="off">Never</option>{[1, 2, 3, 5, 7, 14].map(n => <option key={n} value={n}>{n} day{n === 1 ? '' : 's'}</option>)}</select></label>
            <label className="lbl">Time zone
              <select className="fld" name="tz" defaultValue={e.timezone}>{ZONES.map(z => <option key={z} value={z}>{z}</option>)}</select></label>
            <label className="lbl"><span><input type="checkbox" name="weekends" defaultChecked={e.skip_weekends} /> No reminders on Saturday and Sunday</span></label>
          </div>
        </fieldset>
        <p className="sub">Reminders and the &quot;still waiting&quot; message are sent once a day, in the morning (about 08:30 in India). Emails for new items go out straight away.</p>
        {manage && <Submit className="btn pri">Save approval email settings</Submit>}
      </form>
      {manage && <form action={resetWorkflow.bind(null, slug)} style={{ marginTop: 12 }}><Submit className="btn sm">Reset to standard defaults</Submit></form>}
    </main>
  )
}
