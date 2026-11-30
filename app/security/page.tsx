'use client'
import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { supabaseBrowser } from '@/lib/supabase/client'
import { Submit } from '@/components/Submit'
import { safePath } from '@/lib/safe-path'

export default function Security() {
  const router = useRouter()
  const next = useSearchParams().get('next') ?? '/'
  const safeNext = safePath(next, '/')
  const [factorId, setFactorId] = useState<string | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    (async () => {
      const sb = supabaseBrowser()
      const { data } = await sb.auth.mfa.listFactors()
      const verified = data?.totp?.find(f => f.status === 'verified')
      if (verified) { setFactorId(verified.id); return }
      // remove half-finished enrolments so we can start clean
      for (const f of data?.totp ?? []) await sb.auth.mfa.unenroll({ factorId: f.id })
      const { data: e, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Authenticator app' })
      if (error) { setMsg(error.message); return }
      setFactorId(e.id); setQr(e.totp.qr_code); setSecret(e.totp.secret)
    })()
  }, [])

  async function verify(ev: React.FormEvent) {
    ev.preventDefault()
    if (!factorId) return
    setBusy(true); setMsg(null)
    const sb = supabaseBrowser()
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code: code.trim() })
    setBusy(false)
    if (error) { setMsg('That code was not accepted. Check the time on your phone and try again.'); return }
    router.replace(safeNext); router.refresh()
  }

  return (
    <main className="authwrap">
      <form className="authcard stack" onSubmit={verify}>
        <div><h1>Two-step verification</h1>
          <p className="sub">{qr ? 'Scan this QR code with an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password), then enter the 6-digit code.' : 'Enter the 6-digit code from your authenticator app.'}</p></div>
        {qr && <img src={qr} alt="QR code to add this account to your authenticator app" width={192} height={192} style={{ alignSelf: 'center' }} />}
        {secret && <p className="sub" style={{ textAlign: 'center' }}>Cannot scan? Enter this key manually:<br /><span className="mono">{secret}</span></p>}
        {msg && <div className="flash error" role="alert">{msg}</div>}
        <label className="lbl">6-digit code<input className="fld" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value)} required autoFocus /></label>
        <Submit className="btn pri"  disabled={busy || !factorId}>{busy ? 'Checking…' : 'Verify and continue'}</Submit>
      </form>
    </main>
  )
}
