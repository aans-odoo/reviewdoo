import { PrismaClient, type AIUsageType } from '@prisma/client';
import { decrypt } from '../utils/encryption.js';
import { ServiceUnavailableError, ValidationError } from '../utils/errors.js';
import { GeminiProvider } from '../providers/geminiProvider.js';
import { OpenRouterProvider } from '../providers/openRouterProvider.js';
import { FailoverProvider, type FailoverMember } from '../providers/failoverProvider.js';
import type { AIProvider } from '../providers/aiProvider.js';

const prisma = new PrismaClient();

type IngestionUsageType = 'processing' | 'embedding';

const USAGE_TYPES: IngestionUsageType[] = ['processing', 'embedding'];

const MISSING_INGESTION_AI_CONFIG = 'missing_ingestion_ai_config';

/**
 * Input for replacing a usage type's ordered pool. The array order *is* the
 * failover priority — index 0 is tried first. An empty array clears that pool.
 */
export interface IngestionAIConfigInput {
  processing: string[];
  embedding: string[];
}

export interface IngestionAIConfigHealth {
  ok: boolean;
  missing: IngestionUsageType[];
}

/** A single resolved pool entry, with the health of its underlying config. */
export interface IngestionAIPoolMember {
  configId: string;
  providerName: string;
  modelId: string;
  ownerEmail: string;
  /** True iff the underlying config is still usable (active admin, right type). */
  usable: boolean;
}

export interface IngestionAIConfigResponse {
  processing: IngestionAIPoolMember[];
  embedding: IngestionAIPoolMember[];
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
    email: string;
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

const CONFIG_SELECT = {
  id: true,
  providerName: true,
  modelId: true,
  encryptedKey: true,
  usageType: true,
  isActive: true,
  user: { select: { role: true, isActive: true, email: true } },
} as const;

/** Instantiate a single `AIProvider` from a validated config row. */
function providerFromConfig(config: AIConfigWithUser): AIProvider {
  const apiKey = decrypt(config.encryptedKey);
  return instantiateProvider(config.providerName, apiKey, config.modelId);
}

/**
 * Load a usage type's ordered pool: the `IngestionAIPoolEntry` rows for that
 * type joined to their `AIModelConfig` + owner, sorted by `priority` asc.
 * Returns one element per entry, in failover order, regardless of usability —
 * the caller decides whether to filter (resolution) or surface (UI/health).
 */
async function loadPool(
  usageType: IngestionUsageType
): Promise<Array<{ config: AIConfigWithUser; priority: number }>> {
  const entries = await prisma.ingestionAIPoolEntry.findMany({
    where: { usageType: usageType as AIUsageType },
    orderBy: { priority: 'asc' },
    select: {
      priority: true,
      aiModelConfig: { select: CONFIG_SELECT },
    },
  });

  return entries.map((e) => ({ config: e.aiModelConfig, priority: e.priority }));
}

function toMember(
  config: AIConfigWithUser,
  usageType: IngestionUsageType
): IngestionAIPoolMember {
  return {
    configId: config.id,
    providerName: config.providerName,
    modelId: config.modelId,
    ownerEmail: config.user.email,
    usable: isUsableForIngestion(config, usageType),
  };
}

/**
 * Health is "ok" for a usage type when its pool has at least one *usable*
 * member. A type with an empty pool, or a pool whose every member became
 * unusable (deactivated config / demoted owner), is reported as missing.
 */
async function computeHealth(): Promise<IngestionAIConfigHealth> {
  const missing: IngestionUsageType[] = [];

  for (const usageType of USAGE_TYPES) {
    const pool = await loadPool(usageType);
    const hasUsable = pool.some((p) => isUsableForIngestion(p.config, usageType));
    if (!hasUsable) missing.push(usageType);
  }

  return { ok: missing.length === 0, missing };
}

/**
 * Returns both ordered pools (with per-member usability) plus an overall health
 * summary. Used by the admin "Ingestion → AI Config" page.
 */
export async function getConfig(): Promise<IngestionAIConfigResponse> {
  const [processingPool, embeddingPool] = await Promise.all([
    loadPool('processing'),
    loadPool('embedding'),
  ]);

  const processing = processingPool.map((p) => toMember(p.config, 'processing'));
  const embedding = embeddingPool.map((p) => toMember(p.config, 'embedding'));
  const health = await computeHealth();

  return { processing, embedding, health };
}

/**
 * Validate every id in `configIds` is an eligible config for `usageType`
 * (exists, active, matching type, owned by an active admin) and that there are
 * no duplicates. Throws `ValidationError` on the first problem.
 */
async function validatePoolIds(
  usageType: IngestionUsageType,
  configIds: string[]
): Promise<void> {
  const seen = new Set<string>();
  for (const id of configIds) {
    if (seen.has(id)) {
      throw new ValidationError(`Duplicate ${usageType} config in pool: ${id}`);
    }
    seen.add(id);

    const config = await prisma.aIModelConfig.findUnique({
      where: { id },
      select: CONFIG_SELECT,
    });
    if (!config) {
      throw new ValidationError(`${usageType} config ${id} not found`);
    }
    if (config.usageType !== usageType) {
      throw new ValidationError(`Config ${id} is not a ${usageType} config`);
    }
    if (!config.isActive) {
      throw new ValidationError(`Config ${id} is not active`);
    }
    if (config.user.role !== 'admin' || !config.user.isActive) {
      throw new ValidationError(
        `Config ${id} must belong to an active admin user`
      );
    }
  }
}

/**
 * Replace BOTH usage-type pools atomically. Array order becomes failover
 * priority (index 0 = primary). Each id is validated before any write; on any
 * validation failure nothing is persisted. Empty arrays are allowed (clears a
 * pool) but will surface in `health.missing`.
 */
export async function upsertConfig(
  input: IngestionAIConfigInput
): Promise<IngestionAIConfigResponse> {
  const processing = Array.isArray(input.processing) ? input.processing : [];
  const embedding = Array.isArray(input.embedding) ? input.embedding : [];

  await validatePoolIds('processing', processing);
  await validatePoolIds('embedding', embedding);

  const rebuild = (usageType: IngestionUsageType, ids: string[]) => [
    prisma.ingestionAIPoolEntry.deleteMany({
      where: { usageType: usageType as AIUsageType },
    }),
    ...ids.map((id, index) =>
      prisma.ingestionAIPoolEntry.create({
        data: {
          usageType: usageType as AIUsageType,
          aiModelConfigId: id,
          priority: index,
        },
      })
    ),
  ];

  await prisma.$transaction([
    ...rebuild('processing', processing),
    ...rebuild('embedding', embedding),
  ]);

  return getConfig();
}

/**
 * Build the `FailoverProvider` for `usageType` from its ordered, *usable* pool
 * members. Unusable entries (deactivated config / demoted owner) are skipped so
 * a stale pool entry never breaks resolution. Throws
 * `ServiceUnavailableError('missing_ingestion_ai_config')` when no usable
 * member remains, matching the previous single-provider contract.
 */
async function loadIngestionProvider(
  usageType: IngestionUsageType
): Promise<AIProvider> {
  const pool = await loadPool(usageType);

  const members: FailoverMember[] = pool
    .filter((p) => isUsableForIngestion(p.config, usageType))
    .map((p) => ({
      configId: p.config.id,
      label: `${p.config.providerName}:${p.config.modelId}`,
      provider: providerFromConfig(p.config),
    }));

  if (members.length === 0) {
    throw new ServiceUnavailableError(MISSING_INGESTION_AI_CONFIG);
  }

  return new FailoverProvider(members);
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
  return computeHealth();
}

/**
 * Lists all active `AIModelConfig` rows owned by active admin users - these are
 * the only configs eligible to join an ingestion pool. Used by the admin
 * "Ingestion → AI Config" page to populate the add-to-pool pickers.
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
