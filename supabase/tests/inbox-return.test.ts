import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

// Decisions taken on a page opened from the Approval inbox must return to the inbox.
const actions = readFileSync('app/o/[slug]/settlements/actions.ts', 'utf8')
const page = readFileSync('app/o/[slug]/settlements/[id]/page.tsx', 'utf8')
const inbox = readFileSync('app/o/[slug]/inbox/page.tsx', 'utf8')

describe('return to the Approval inbox', () => {
  it('inbox links mark where the person came from', () => {
    expect(inbox.match(/from=inbox/g)?.length).toBeGreaterThanOrEqual(2)
  })
  it.each(['verifySettlement', 'approveSettlement', 'holdSettlement', 'releaseSettlement', 'authorisePayment', 'returnToDraft'])('%s goes back to the inbox on success and stays put on errors', fn => {
    const body = actions.slice(actions.indexOf(`export async function ${fn}`)).split('\nexport async function ')[0]
    expect(body).toMatch(/back\(after\(slug, fd, path\), 'ok'/)
    expect(body).not.toMatch(/back\(path, 'ok'/)
    expect(body).toMatch(/back\(path, 'error'/)
  })
  it('the settlement page forwards the marker with every decision form', () => {
    for (const fn of ['verifySettlement', 'approveSettlement', 'holdSettlement', 'releaseSettlement', 'authorisePayment', 'returnToDraft'])
      expect(page).toMatch(new RegExp(`action=\\{${fn}\\.bind\\(null, slug\\)\\}[^>]*>\\{fromInbox && <input type="hidden" name="from" value="inbox" />\\}`))
  })
})
