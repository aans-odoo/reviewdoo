import { PrismaClient } from '@prisma/client';
import { decrypt } from '../utils/encryption.js';
import { ServiceUnavailableError, ValidationError } from '../utils/errors.js';
import { GeminiProvider } from '../providers/geminiProvider.js';
import { OpenRouterProvider } from '../providers/openRouterProvider.js';
import type { AIProvider } from '../providers/aiProvider.js';

const prisma = new PrismaClient();

type IngestionUsageType = 'processing' | 'embedding';

const MISSING_INGESTION_AI_CONFIG = 'missing_ingestion_ai_config';

export interface IngestionAIConfigInput {
  processingConfigId: string;
  embeddingConfigId: string;
}

export interface IngestionAIConfigHealth {
  ok: boolean;
  missing: IngestionUsageType[];
}

export interface IngestionAIConfigResponse {
  processingConfigId: string | null;
  embeddingConfigId: string | null;
  health: IngestionAIConfigHealth;
}

export interface IngestionAIConfigOption {
  id: string;
  providerName: string;
  modelId: string;
  usageType: IngestionUsageType;
  ownerUserId: string;
  ownerEmail: string;
}

interface AIConfigWithUser {
  id: string;
  providerName: string;
  modelId: string;
  encryptedKey: string;
  usageType: string;
  isActive: boolean;
  user: {
    role: string;
    isActive: boolean;
  };
}

function instantiateProvider(
  providerName: string,
  apiKey: string,
  modelId: string
): AIProvider {
  switch (providerName) {
    case 'gemini':
      return new GeminiProvider(apiKey, modelId);
    case 'openrouter':
      return new OpenRouterProvider(apiKey, modelId);
    default:
      throw new ServiceUnavailableError(MISSING_INGESTION_AI_CONFIG);
  }
}

/**
 * Returns true iff the loaded `AIModelConfig` is usable for ingestion under
 * `expectedUsage`: it must exist, be active, have the matching usage type, and
 * its owning user must be an active admin.
 */
function isUsableForIngestion(
  config: AIConfigWithUser | null,
  expectedUsage: IngestionUsageType
): config is AIConfigWithUser {
  if (!config) return false;
  if (!config.isActive) return false;
  if (config.usageType !== expectedUsage) return false;
  if (config.user.role !== 'admin') return false;
  if (!config.user.isActive) return false;
  return true;
}

async function loadConfigWithUser(
  configId: string | null | undefined
): Promise<AIConfigWithUser | null> {
  if (!configId) return null;
  return prisma.aIModelConfig.findUnique({
    where: { id: configId },
    select: {
      id: true,
      providerName: true,
      modelId: true,
      encryptedKey: true,
      usageType: true,
      isActive: true,
      user: {
        select: {
          role: true,
          isActive: true,
        },
      },
    },
  });
}

async function computeHealth(
  processingConfigId: string | null,
  embeddingConfigId: string | null
): Promise<IngestionAIConfigHealth> {
  const missing: IngestionUsageType[] = [];

  const processing = await loadConfigWithUser(processingConfigId);
  if (!isUsableForIngestion(processing, 'processing')) {
    missing.push('processing');
  }

  const embedding = await loadConfigWithUser(embeddingConfigId);
  if (!isUsableForIngestion(embedding, 'embedding')) {
    missing.push('embedding');
  }

  return { ok: missing.length === 0, missing };
}

/**
 * Returns the singleton Ingestion AI configuration along with a fresh health
 * summary. If no row has been written yet, returns null IDs and a health report
 * flagging both sides as missing.
 */
export async function getConfig(): Promise<IngestionAIConfigResponse> {
  const row = await prisma.ingestionAIConfig.findFirst();
  const processingConfigId = row?.processingConfigId ?? null;
  const embeddingConfigId = row?.embeddingConfigId ?? null;
  const health = await computeHealth(processingConfigId, embeddingConfigId);
  return { processingConfigId, embeddingConfigId, health };
}

/**
 * Atomically writes the singleton Ingestion AI configuration. Both referenced
 * `AIModelConfig` rows must exist, be active, have the matching usage type, and
 * belong to an active admin user. On any validation failure, throws
 * `ValidationError` and persists nothing.
 */
export async function upsertConfig(
  input: IngestionAIConfigInput
): Promise<IngestionAIConfigResponse> {
  if (!input.processingConfigId || typeof input.processingConfigId !== 'string') {
    throw new ValidationError('processingConfigId is required');
  }
  if (!input.embeddingConfigId || typeof input.embeddingConfigId !== 'string') {
    throw new ValidationError('embeddingConfigId is required');
  }

  const processing = await loadConfigWithUser(input.processingConfigId);
  if (!processing) {
    throw new ValidationError(
      `processingConfigId ${input.processingConfigId} not found`
    );
  }
  if (processing.usageType !== 'processing') {
    throw new ValidationError(
      `processingConfigId ${input.processingConfigId} is not a processing config`
    );
  }
  if (!processing.isActive) {
    throw new ValidationError(
      `processingConfigId ${input.processingConfigId} is not active`
    );
  }
  if (processing.user.role !== 'admin' || !processing.user.isActive) {
    throw new ValidationError(
      `processingConfigId ${input.processingConfigId} must belong to an active admin user`
    );
  }

  const embedding = await loadConfigWithUser(input.embeddingConfigId);
  if (!embedding) {
    throw new ValidationError(
      `embeddingConfigId ${input.embeddingConfigId} not found`
    );
  }
  if (embedding.usageType !== 'embedding') {
    throw new ValidationError(
      `embeddingConfigId ${input.embeddingConfigId} is not an embedding config`
    );
  }
  if (!embedding.isActive) {
    throw new ValidationError(
      `embeddingConfigId ${input.embeddingConfigId} is not active`
    );
  }
  if (embedding.user.role !== 'admin' || !embedding.user.isActive) {
    throw new ValidationError(
      `embeddingConfigId ${input.embeddingConfigId} must belong to an active admin user`
    );
  }

  const existing = await prisma.ingestionAIConfig.findFirst();

  await (existing
    ? prisma.ingestionAIConfig.update({
        where: { id: existing.id },
        data: {
          processingConfigId: input.processingConfigId,
          embeddingConfigId: input.embeddingConfigId,
        },
      })
    : prisma.ingestionAIConfig.create({
        data: {
          processingConfigId: input.processingConfigId,
          embeddingConfigId: input.embeddingConfigId,
        },
      }));

  return getConfig();
}

/**
 * Loads the singleton row, validates the referenced `AIModelConfig` for
 * `usageType`, and returns an instantiated `AIProvider`. Throws
 * `ServiceUnavailableError('missing_ingestion_ai_config')` if no row exists,
 * the referenced config is missing/deactivated, the usage type no longer
 * matches, or its owning user is no longer an active admin.
 */
async function loadIngestionProvider(
  usageType: IngestionUsageType
): Promise<AIProvider> {
  const row = await prisma.ingestionAIConfig.findFirst();
  if (!row) {
    throw new ServiceUnavailableError(MISSING_INGESTION_AI_CONFIG);
  }

  const configId =
    usageType === 'processing' ? row.processingConfigId : row.embeddingConfigId;
  if (!configId) {
    throw new ServiceUnavailableError(MISSING_INGESTION_AI_CONFIG);
  }

  const config = await loadConfigWithUser(configId);
  if (!isUsableForIngestion(config, usageType)) {
    throw new ServiceUnavailableError(MISSING_INGESTION_AI_CONFIG);
  }

  const apiKey = decrypt(config.encryptedKey);
  return instantiateProvider(config.providerName, apiKey, config.modelId);
}

export async function getProcessingProvider(): Promise<AIProvider> {
  return loadIngestionProvider('processing');
}

export async function getEmbeddingProvider(): Promise<AIProvider> {
  return loadIngestionProvider('embedding');
}

/**
 * Returns the health summary without throwing. Used by the admin dashboard
 * banner so it can render a "configure ingestion AI" warning without triggering
 * the same `ServiceUnavailableError` the pipeline relies on.
 */
export async function getHealth(): Promise<IngestionAIConfigHealth> {
  const row = await prisma.ingestionAIConfig.findFirst();
  return computeHealth(
    row?.processingConfigId ?? null,
    row?.embeddingConfigId ?? null
  );
}

/**
 * Lists all active `AIModelConfig` rows owned by active admin users - these are
 * the only configs eligible to be referenced from the singleton
 * `IngestionAIConfig`. Used by the admin "Ingestion → AI Config" page to
 * populate processing/embedding dropdowns.
 */
export async function listOptions(): Promise<IngestionAIConfigOption[]> {
  const configs = await prisma.aIModelConfig.findMany({
    where: {
      isActive: true,
      user: { role: 'admin', isActive: true },
    },
    select: {
      id: true,
      providerName: true,
      modelId: true,
      usageType: true,
      userId: true,
      user: { select: { email: true } },
    },
    orderBy: [{ usageType: 'asc' }, { providerName: 'asc' }, { modelId: 'asc' }],
  });

  return configs.map((c) => ({
    id: c.id,
    providerName: c.providerName,
    modelId: c.modelId,
    usageType: c.usageType as IngestionUsageType,
    ownerUserId: c.userId,
    ownerEmail: c.user.email,
  }));
}
