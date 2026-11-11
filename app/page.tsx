import { redirect } from 'next/navigation'
import { supabaseServer } from '@/lib/supabase/server'
import { landing } from '@/app/login/actions'

export default async function Home() {
  const sb = await supabaseServer()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  await landing()
}
