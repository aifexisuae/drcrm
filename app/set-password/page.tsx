import { redirect } from 'next/navigation'
import { z } from 'zod'
import { supabaseServer } from '@/lib/supabase/server'
import { requireUser, flash, back } from '@/lib/auth'
import { landing } from '../login/actions'
import { Submit } from '@/components/Submit'

async function setPassword(formData: FormData) {
  'use server'
  const p = z.object({ password: z.string().min(12, 'Use at least 12 characters').max(128), confirm: z.string() })
    .refine(v => v.password === v.confirm, 'Passwords do not match').safeParse(Object.fromEntries(formData))
  if (!p.success) back('/set-password', 'error', p.error.issues[0].message)
  const sb = await supabaseServer()
  const { error } = await sb.auth.updateUser({ password: p.data.password })
  if (error) back('/set-password', 'error', error.message)
  await landing()
}

export default async function SetPassword({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser()
  const f = flash(await searchParams)
  return (
    <main className="authwrap">
      <form className="authcard stack" action={setPassword}>
        <div><h1>Choose a password</h1><p className="sub">At least 12 characters. You will be asked to set up two-step verification next if your organisation requires it.</p></div>
        {f.error && <div className="flash error" role="alert">{f.error}</div>}
        <label className="lbl">New password<input className="fld" name="password" type="password" autoComplete="new-password" minLength={12} required /></label>
        <label className="lbl">Confirm password<input className="fld" name="confirm" type="password" autoComplete="new-password" minLength={12} required /></label>
        <Submit className="btn pri">Save password</Submit>
      </form>
    </main>
  )
}
