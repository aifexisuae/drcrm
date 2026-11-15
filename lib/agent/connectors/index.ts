import 'server-only'
import type { SourceType } from '../rules'
import type { Connector, Secret } from './types'
import { imapConnector } from './imap'
import { sftpConnector } from './sftp'
import { gdriveConnector } from './gdrive'

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function openConnector(type: SourceType, config: Record<string, any>, secret: Secret): Promise<Connector> {
  if (type === 'imap') return imapConnector(config as any, secret)
  if (type === 'sftp') return sftpConnector(config as any, secret)
  if (type === 'gdrive') return gdriveConnector(config as any, secret)
  throw new Error('This source receives files; it has nothing to poll.')
}
