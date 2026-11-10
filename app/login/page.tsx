import { signIn } from './actions'
import { flash } from '@/lib/auth'

export default async function Login({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const f = flash(sp)
  const next = typeof sp.next === 'string' ? sp.next : ''
  return (
    <main className="authwrap">
      <form className="authcard stack" action={signIn}>
        <div><h1>Sign in</h1><p className="sub">Nemus CRM · Doctor business and settlement</p></div>
        {f.error && <div className="flash error" role="alert">{f.error}</div>}
        {f.ok && <div className="flash ok">{f.ok}</div>}
        <input type="hidden" name="next" value={next} />
        <label className="lbl">Email<input className="fld" name="email" type="email" autoComplete="username" required autoFocus /></label>
        <label className="lbl">Password<input className="fld" name="password" type="password" autoComplete="current-password" required /></label>
        <button className="btn pri" type="submit">Sign in</button>
        <a href="/forgot-password" style={{ fontSize: 14 }}>Forgot your password?</a>
      </form>
    </main>
  )
}
