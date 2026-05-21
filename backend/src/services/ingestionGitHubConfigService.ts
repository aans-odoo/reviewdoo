import { PrismaClient } from '@prisma/client';
import { encrypt, decrypt } from '../utils/encryption.js';
import { ServiceUnavailableError, ValidationError } from '../utils/errors.js';
import { getAdapter } from '../platforms/registry.js';
import type { AdapterRequestContext } from '../platforms/types.js';

const prisma = new PrismaClient();

export type IngestionGitHubCredentialKind = 'pat' | 'app_installation';

const SUPPORTED_CREDENTIAL_KINDS: readonly IngestionGitHubCredentialKind[] = [
  'pat',
  'app_installation',
];

export interface IngestionGitHubConfigInput {
  credentialKind: IngestionGitHubCredentialKind;
  /** Plaintext credential - only ever accepted on input, never returned. */
  credential: string;
  /** `owner/repo` scopes; empty array means all accessible repositories. */
  allowedScopes: string[];
}

export interface IngestionGitHubConfigResponse {
  credentialKind: IngestionGitHubCredentialKind;
  allowedScopes: string[];
  /** Whether a credential is stored. The plaintext is never returned. */
  credentialSet: boolean;
  validatedAt: Date | null;
  validationError: string | null;
}

interface StoredConfig {
  id: string;
  credentialKind: string;
  encryptedCredential: string;
  allowedScopes: string[];
  validatedAt: Date | null;
  validationError: string | null;
}

function toResponse(row: StoredConfig): IngestionGitHubConfigResponse {
  return {
    credentialKind: row.credentialKind as IngestionGitHubCredentialKind,
    allowedScopes: [...row.allowedScopes],
    credentialSet: row.encryptedCredential.length > 0,
    validatedAt: row.validatedAt,
    validationError: row.validationError,
  };
}

function validateInput(input: IngestionGitHubConfigInput): void {
  if (!SUPPORTED_CREDENTIAL_KINDS.includes(input.credentialKind)) {
    throw new ValidationError(
      `Unsupported credentialKind: ${input.credentialKind}. Expected one of: ${SUPPORTED_CREDENTIAL_KINDS.join(', ')}`
    );
  }
  if (typeof input.credential !== 'string' || input.credential.trim().length === 0) {
    throw new ValidationError('credential is required');
  }
  if (!Array.isArray(input.allowedScopes)) {
    throw new ValidationError('allowedScopes must be an array');
  }
  for (const scope of input.allowedScopes) {
    if (typeof scope !== 'string' || scope.trim().length === 0) {
      throw new ValidationError('allowedScopes entries must be non-empty strings');
    }
  }
}

/**
 * Returns the current Ingestion GitHub configuration, or `null` if none exists.
 * The plaintext credential is never included in the response.
 */
export async function getConfig(): Promise<IngestionGitHubConfigResponse | null> {
  const row = await prisma.ingestionGitHubConfig.findFirst();
  if (!row) return null;
  return toResponse(row);
}

/**
 * Validates the credential against the platform adapter, then persists the
 * (encrypted) configuration. On a non-OK validation result, throws
 * `ValidationError` with the platform-supplied error message and writes
 * nothing.
 *
 * The configuration is a singleton row: any existing row is updated in place;
 * otherwise a new row is created.
 */
export async function upsertConfig(
  input: IngestionGitHubConfigInput
): Promise<IngestionGitHubConfigResponse> {
  validateInput(input);

  const adapter = getAdapter('github');
  const ctx: AdapterRequestContext = {
    credential: input.credential,
    allowedScopes: [...input.allowedScopes],
  };

  const result = await adapter.validateCredential(ctx);
  if (!result.ok) {
    throw new ValidationError(
      result.error ?? 'GitHub credential validation failed'
    );
  }

  const encryptedCredential = encrypt(input.credential);
  const validatedAt = new Date();
  const allowedScopes = [...input.allowedScopes];

  const existing = await prisma.ingestionGitHubConfig.findFirst();

  const row = existing
    ? await prisma.ingestionGitHubConfig.update({
        where: { id: existing.id },
        data: {
          credentialKind: input.credentialKind,
          encryptedCredential,
          allowedScopes,
          validatedAt,
          validationError: null,
        },
      })
    : await prisma.ingestionGitHubConfig.create({
        data: {
          credentialKind: input.credentialKind,
          encryptedCredential,
          allowedScopes,
          validatedAt,
          validationError: null,
        },
      });

  return toResponse(row);
}

/**
 * Loads the singleton config, decrypts the credential, and returns an
 * `AdapterRequestContext` for the platform adapter. Throws
 * `ServiceUnavailableError('missing_ingestion_github_config')` if no
 * configuration has been set.
 */
export async function getAdapterRequestContext(): Promise<AdapterRequestContext> {
  const row = await prisma.ingestionGitHubConfig.findFirst();
  if (!row) {
    throw new ServiceUnavailableError('missing_ingestion_github_config');
  }
  return {
    credential: decrypt(row.encryptedCredential),
    allowedScopes: [...row.allowedScopes],
  };
}
