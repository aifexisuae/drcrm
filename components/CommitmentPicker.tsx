'use client'
import { useRouter } from 'next/navigation'
import { SearchSelect, type Option } from '@/components/SearchSelect'

/** Type a doctor's name or code, pick one, and the page shows that doctor's current percentage and history. */
export function CommitmentPicker({ slug, options, selected }: { slug: string; options: Option[]; selected: string }) {
  const router = useRouter()
  return <SearchSelect name="picker" options={options} defaultValue={selected} placeholder="Type a doctor’s name or code, for example DMB189…" onPick={id => router.push(`/o/${slug}/commitments?doctor=${id}`, { scroll: false })} />
}
