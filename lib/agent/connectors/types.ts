import type { RemoteItem } from '../rules'

/** Credentials as entered by an admin; stored encrypted, never shown again. */
export type Secret = { password?: string; private_key?: string; passphrase?: string; service_account_json?: string }

export type Fetched = { buf: Buffer; contentType?: string }

/** One kind of place files come from. `list` is cheap (names and identities only); `fetch` downloads one file. */
export interface Connector {
  /** Remote files that look like statements (csv, xlsx, pdf), newest first. Never downloads content. */
  list(limit: number): Promise<RemoteItem[]>
  /** Set by list(): what the source looked at, so an empty result can be explained. */
  diag?: string
  fetch(item: RemoteItem): Promise<Fetched>
  /** Called when a file was handled, so the source can mark it (for example mark an email as read). Optional. */
  done?(item: RemoteItem): Promise<void>
  /** Files that arrive together (the attachments of one email) share a key; the whole group is moved once every member is handled. Defaults to one file per group. */
  groupKey?(item: RemoteItem): string
  /** Moves a handled file to a folder on the source and says where it went. Optional: a source that cannot move files leaves them. */
  move?(item: RemoteItem, folder: string, o: { month: string; monthFolders: boolean }): Promise<string>
  close(): Promise<void>
}

export const STATEMENT_EXT = /\.(csv|xlsx|xlsm|pdf|txt)$/i
export const MAX_FETCH_BYTES = 25 * 1024 * 1024
