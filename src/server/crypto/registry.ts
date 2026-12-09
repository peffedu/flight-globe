import 'server-only';
import type { AnyPgColumn, AnyPgTable } from 'drizzle-orm/pg-core';
import { emailSources, llmCredentials } from '@/server/db/schema';
import type { SecretPurpose } from './envelope';

/** Every encrypted column (T2). The rotation script walks this list; add new columns here. */
export interface EncryptedColumn {
  name: string;
  table: AnyPgTable;
  column: AnyPgColumn;
  purpose: SecretPurpose;
  idColumn: AnyPgColumn;
  userIdColumn: AnyPgColumn;
}

export const ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  {
    name: 'email_sources.refresh_token_enc',
    table: emailSources,
    column: emailSources.refreshTokenEnc,
    purpose: 'oauth_refresh_token',
    idColumn: emailSources.id,
    userIdColumn: emailSources.userId,
  },
  {
    name: 'email_sources.access_token_enc',
    table: emailSources,
    column: emailSources.accessTokenEnc,
    purpose: 'oauth_access_token',
    idColumn: emailSources.id,
    userIdColumn: emailSources.userId,
  },
  {
    name: 'llm_credentials.api_key_enc',
    table: llmCredentials,
    column: llmCredentials.apiKeyEnc,
    purpose: 'llm_api_key',
    idColumn: llmCredentials.id,
    userIdColumn: llmCredentials.userId,
  },
];
