import { PrismaClient } from '@prisma/client';
import { encrypt, decrypt } from '../utils/encryption.js';
import { registerSecret } from '../utils/redact.js';
import { KeyValidationError, ValidationError } from '../utils/errors.js';
import { getAppSettings } from './appSettingsService.js';
import {
  FetchError,
  checkOdooApiKey,
  odooSettings,
  type FetchFn,
  type OdooSettings,
} from '../mcp/odooTask.js';
import type { OdooApiKeyStatus } from '../types/api.js';

/**
 * Odoo.com API key for the `odoo_fetch_task` MCP tool, stored on the
 * AppSettings singleton so admins can rotate it without a restart.
 *
 * The key is encrypted with AES-256-GCM (ENCRYPTION_KEY) before it is written.
 * Only its last 4 characters are ever returned by the API.
 */

const prisma = new PrismaClient();

const MAX_KEY_LENGTH = 512;

export async function getOdooApiKeyStatus(): Promise<OdooApiKeyStatus> {
  const row = await prisma.appSettings.findFirst({
    select: { odooApiKeyEncrypted: true, odooApiKeyHint: true },
  });
  return row?.odooApiKeyEncrypted
    ? { configured: true, keyHint: row.odooApiKeyHint }
    : { configured: false, keyHint: null };
}

/**
 * Validates the key against Odoo with one read call, then stores it
 * encrypted, replacing any previous key.
 */
export async function setOdooApiKey(rawKey: string, fetchFn: FetchFn = fetch): Promise<OdooApiKeyStatus> {
  const apiKey = rawKey.trim();
  if (!apiKey) throw new ValidationError('apiKey is required');
  if (apiKey.length > MAX_KEY_LENGTH || /\s/.test(apiKey)) {
    throw new ValidationError('apiKey does not look like an Odoo API key');
  }

  // Keeps the plaintext out of any error that gets logged while we handle it.
  const unregister = registerSecret(apiKey);
  try {
    try {
      await checkOdooApiKey(odooSettings(apiKey), fetchFn);
    } catch (err) {
      if (err instanceof FetchError) throw new KeyValidationError(`Odoo rejected the key: ${err.message}`);
      throw err;
    }

    const { id } = await getAppSettings();
    await prisma.appSettings.update({
      where: { id },
      data: {
        odooApiKeyEncrypted: encrypt(apiKey),
        odooApiKeyHint: apiKey.slice(-4),
        odooApiKeyUpdatedAt: new Date(),
      },
    });
  } finally {
    unregister();
  }
  return getOdooApiKeyStatus();
}

export async function clearOdooApiKey(): Promise<OdooApiKeyStatus> {
  await prisma.appSettings.updateMany({
    data: { odooApiKeyEncrypted: null, odooApiKeyHint: null, odooApiKeyUpdatedAt: null },
  });
  return getOdooApiKeyStatus();
}

/**
 * Settings for the `odoo_fetch_task` tool, read on every call so a rotated
 * key applies immediately. Returns null when no key is saved. Throws a
 * client-safe {@link FetchError} when the saved key cannot be decrypted
 * (for example after ENCRYPTION_KEY was changed).
 */
export async function resolveOdooSettings(): Promise<OdooSettings | null> {
  const row = await prisma.appSettings.findFirst({ select: { odooApiKeyEncrypted: true } });
  if (!row?.odooApiKeyEncrypted) return null;
  let apiKey: string;
  try {
    apiKey = decrypt(row.odooApiKeyEncrypted);
  } catch {
    throw new FetchError(
      'The saved Odoo.com API key cannot be read. Ask a Reviewdoo admin to save it again in App Settings > API Keys.',
    );
  }
  return odooSettings(apiKey);
}
