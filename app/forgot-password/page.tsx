import { sendReset } from '../login/actions'
import { flash } from '@/lib/auth'
import { Submit } from '@/components/Submit'

export default async function Forgot({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = flash(await searchParams)
  return (
    <main className="authwrap">
      <form className="authcard stack" action={sendReset}>
        <div><h1>Reset password</h1><p className="sub">We will email you a link.</p></div>
        {f.ok && <div className="flash ok">{f.ok}</div>}
        <label className="lbl">Email<input className="fld" name="email" type="email" required autoFocus /></label>
        <Submit className="btn pri">Send reset link</Submit>
        <a href="/login" style={{ fontSize: 14 }}>Back to sign in</a>
      </form>
    </main>
  )
}
