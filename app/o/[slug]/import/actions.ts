'use server'
import { loadOrg, can } from '@/lib/auth'
import { runImport, type ImportResult } from '@/lib/import/service'
import type { Kind } from '@/lib/import/rows'

const NEEDS: Record<Kind, string> = { doctors: 'doctors.manage', distributors: 'distributors.manage', pharmacies: 'pharmacies.manage', mappings: 'pharmacies.manage', products: 'products.manage', chemistcodes: 'pharmacies.manage', hqs: 'doctors.manage' }

export async function importFile(slug: string, _prev: ImportResult | null, fd: FormData): Promise<ImportResult> {
  const { sb, org, user, ...rest } = await loadOrg(slug, `/o/${slug}/import`)
  const kind = String(fd.get('kind')) as Kind
  const dry = fd.get('mode') !== 'import'
  const empty = { dry, kind, total: 0, created: 0, skipped: 0, errors: [] }
  if (!(kind in NEEDS)) return { ...empty, fatal: 'Choose what you are importing.' }
  if (!can({ sb, org, user, ...rest } as never, NEEDS[kind])) return { ...empty, fatal: 'You do not have permission to import this.' }
  const file = fd.get('file')
  if (!(file instanceof File)) return { ...empty, fatal: 'Choose a file to upload.' }
  try { return await runImport({ sb, org, user, ...rest } as never, kind, file, dry) } catch (e) { return { ...empty, fatal: (e as Error).message } }
}
