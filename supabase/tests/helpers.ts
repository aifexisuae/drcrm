import { Client } from 'pg'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const ADMIN_URL = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@/postgres?host=/tmp&port=54329'
const DB = 'nemus_rls_test'

/** The admin URL with its database name replaced by the disposable test database. Works for both "…/postgres" and "…/postgres?host=…" forms. */
export function testDbUrl(adminUrl: string = ADMIN_URL): string {
  // Not new URL(): a socket URL such as postgres://postgres@/postgres?host=/tmp has no host and is not a valid WHATWG URL.
  const m = /^(postgres(?:ql)?:\/\/[^/?#]*)(?:\/([^?#]*))?(\?[^#]*)?$/.exec(adminUrl)
  if (!m) throw new Error('TEST_PG_ADMIN_URL is not a postgres:// URL')
  return `${m[1]}/${DB}${m[3] ?? ''}`
}

export async function resetDatabase() {
  const admin = new Client({ connectionString: ADMIN_URL })
  await admin.connect()
  await admin.query(`drop database if exists ${DB} with (force)`)
  await admin.query(`create database ${DB}`)
  await admin.end()
  const c = await connect()
  const dir = join(__dirname, '..', 'migrations')
  await c.query(readFileSync(join(__dirname, '00_auth_stub.sql'), 'utf8'))
  for (const f of readdirSync(dir).sort()) await c.query(readFileSync(join(dir, f), 'utf8'))
  return c
}

export async function connect() {
  const c = new Client({ connectionString: testDbUrl() })
  await c.connect()
  // Never run the bootstrap SQL against anything but the disposable database (the admin database survives resets).
  const { rows } = await c.query('select current_database() as db')
  if (rows[0].db !== DB) { await c.end(); throw new Error(`Refusing to use database "${rows[0].db}": tests run only in ${DB}`) }
  await c.query("set timezone = 'UTC'")   // as on Supabase: current_date must match the UTC dates the tests compute
  return c
}

/** Run SQL as a Supabase-style session: role "authenticated" with a JWT. */
export async function asUser<T>(c: Client, uid: string | null, fn: () => Promise<T>, aal: 'aal1' | 'aal2' = 'aal2'): Promise<T> {
  await c.query('begin'); (c as any).__inTx = true
  try {
    await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`)
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role: 'authenticated', aal } : {})])
    const r = await fn()
    await c.query('rollback'); (c as any).__inTx = false  // tests never leak state
    return r
  } catch (e) {
    await c.query('rollback'); (c as any).__inTx = false
    throw e
  }
}

/** Same as asUser but commits, for building multi-step scenarios as a given user. */
export async function asUserCommit<T>(c: Client, uid: string, fn: () => Promise<T>, aal: 'aal1' | 'aal2' = 'aal2'): Promise<T> {
  await c.query('begin'); (c as any).__inTx = true
  try {
    await c.query('set local role authenticated')
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated', aal })])
    const r = await fn()
    await c.query('commit'); (c as any).__inTx = false
    return r
  } catch (e) {
    await c.query('rollback'); (c as any).__inTx = false
    throw e
  }
}

/** Runs a statement that must fail. Uses a savepoint so the surrounding transaction stays usable. */
export async function denied(c: Client, fn: () => Promise<unknown>, match?: RegExp) {
  const inTx = (c as any).__inTx === true
  if (inTx) await c.query('savepoint denied_sp')
  let err: Error | null = null
  try {
    const res: any = await fn()
    // RLS on UPDATE/DELETE hides rows instead of raising: treat "nothing changed" as a denial
    if (res && res.rowCount === 0 && (res.command === 'UPDATE' || res.command === 'DELETE')) throw new Error('row-level security: 0 rows affected')
  } catch (e) { err = e as Error }
  if (inTx) await c.query('rollback to savepoint denied_sp')
  if (!err) throw new Error('expected the statement to be denied, but it succeeded')
  if (match && !match.test(err.message)) throw new Error(`denied, but with unexpected message: ${err.message}`)
}

/** kept for compatibility */
export const expectDenied = denied

export async function newUser(c: Client, email: string): Promise<string> {
  const r = await c.query(`insert into auth.users (email) values ($1) returning id`, [email])
  return r.rows[0].id
}
