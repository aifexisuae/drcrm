import { redirect } from 'next/navigation'

/** The cockpit is now the home page. This address is kept so bookmarks and links still work. */
export default async function CockpitMoved({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string>> }) {
  const { slug } = await params
  const q = new URLSearchParams(await searchParams).toString()
  redirect(`/o/${slug}${q ? `?${q}` : ''}`)
}
