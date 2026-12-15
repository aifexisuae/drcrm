import Link from 'next/link'
import { loadOrg, flash } from '@/lib/auth'
import { EVENT_TYPES } from '@/lib/permissions'
import { savePrefs, saveMyApprovalEmails } from '../notifications/actions'
import { Submit } from '@/components/Submit'
import { THEMES } from '@/lib/ui/themes'
import { myTheme } from '@/lib/ui/prefs'
import { saveMyTheme } from './actions'

export default async function MySettings({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const f = flash(await searchParams)
  const { sb, user, org, roleName } = await loadOrg(slug, `/o/${slug}/settings`)
  const { data: prefs } = await sb.from('notification_preferences').select('event_type,in_app,email').eq('user_id', user.id).eq('org_id', org.id)
  const { data: mine } = await sb.from('approval_email_user').select('email_enabled,reminders_enabled').eq('org_id', org.id).eq('user_id', user.id).maybeSingle()
  const theme = await myTheme(sb, user.id)
  const pref = (t: string) => prefs?.find(p => p.event_type === t) ?? { in_app: true, email: false }
  return (
    <main>
      <h1>My settings</h1>
      <p className="sub">These settings are personal to you. They do not change anything for other people in {org.name}.</p>
      {f.error && <div className="flash error" role="alert">{f.error}</div>}
      {f.ok && <div className="flash ok" role="status">{f.ok}</div>}
      <div className="split">
        <div className="l">
          <div className="card">
            <h2>Profile</h2>
            <dl className="kv">
              <dt>Email</dt><dd>{user.email}</dd>
              <dt>Role</dt><dd>{roleName}</dd>
              <dt>Organisation</dt><dd>{org.name}</dd>
            </dl>
          </div>
          <form className="card" action={saveMyTheme.bind(null, slug)}>
            <h2>Appearance</h2>
            <p className="sub">Choose how the app looks for you. It does not change anyone else&rsquo;s screens, and it follows you on every device.</p>
            <div className="theme-pick">
              {THEMES.map(t => (
                <label key={t.id} className="theme-opt">
                  <input type="radio" name="theme" value={t.id} defaultChecked={theme === t.id} />
                  <span className="theme-card">
                    <span className="theme-prev" style={{ background: t.swatch.page }} aria-hidden="true">
                      <i style={{ background: t.swatch.side, borderRight: t.swatch.side === '#ffffff' ? '1px solid #e2e5ee' : 'none' }}><b style={{ background: t.swatch.accent }} /><b style={{ background: t.swatch.accent, opacity: .45 }} /><b style={{ background: t.swatch.accent, opacity: .45 }} /></i>
                      <em><s /><s /></em>
                    </span>
                    <strong>{t.label}</strong>
                    <small>{t.blurb}</small>
                  </span>
                </label>
              ))}
            </div>
            <Submit className="btn pri">Save look</Submit>
          </form>
          <form className="card" action={saveMyApprovalEmails.bind(null, slug)}>
            <h2>My approval emails</h2>
            <p className="sub">Things waiting for your approval are always in your Approval inbox. Choose whether they are also emailed to you.</p>
            <label className="lbl"><span><input type="checkbox" name="email" defaultChecked={mine?.email_enabled ?? true} /> Email me when something needs my approval</span></label>
            <label className="lbl"><span><input type="checkbox" name="reminders" defaultChecked={mine?.reminders_enabled ?? true} /> Remind me about items still waiting (when the organisation sends reminders)</span></label>
            <Submit className="btn pri">Save</Submit>
          </form>
          <div className="card">
            <h2>Sign-in and security</h2>
            <p className="sub">Change your password, or add two-step verification with an authenticator app.</p>
            <div className="row">
              <Link className="btn sm" href="/set-password">Change password</Link>
              <Link className="btn sm" href={`/security?next=${encodeURIComponent(`/o/${slug}/settings`)}`}>Two-step verification</Link>
            </div>
          </div>
        </div>
        <form className="card r" action={savePrefs.bind(null, slug)}>
          <h2>Notification preferences</h2>
          <p className="sub">Choose which events appear in your inbox, and which are also sent to your email.</p>
          <table><thead><tr><th>Event</th><th>In app</th><th>Email</th></tr></thead><tbody>
            {EVENT_TYPES.map(e => (
              <tr key={e.type}><td>{e.label}</td>
                <td><input type="checkbox" name={`in_${e.type}`} defaultChecked={pref(e.type).in_app} aria-label={`${e.label} in app`} /></td>
                <td><input type="checkbox" name={`em_${e.type}`} defaultChecked={pref(e.type).email} aria-label={`${e.label} by email`} /></td></tr>
            ))}
          </tbody></table>
          <Submit className="btn pri">Save preferences</Submit>
        </form>
      </div>
    </main>
  )
}
