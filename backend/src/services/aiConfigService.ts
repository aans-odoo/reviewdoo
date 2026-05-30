import { PrismaClient } from '@prisma/client';
import { encrypt, decrypt } from '../utils/encryption.js';
import { NotFoundError, ServiceUnavailableError, ValidationError } from '../utils/errors.js';
import { GeminiProvider } from '../providers/geminiProvider.js';
import { OpenRouterProvider } from '../providers/openRouterProvider.js';
import type { AIProvider } from '../providers/aiProvider.js';
import type {
  CreateAIModelConfigInput,
  UpdateAIModelConfigInput,
  AIModelConfigResponse,
  TestAIModelConfigResult,
} from '../types/api.js';

const prisma = new PrismaClient();

const SUPPORTED_PROVIDERS = ['gemini', 'openrouter'];

function toConfigResponse(config: {
  id: string;
  providerName: string;
  modelId: string;
  encryptedKey: string;
  usageType: string;
  isActive: boolean;
  userId: string;
  createdAt: Date;
  updatedAt: Date;
}): AIModelConfigResponse {
  return {
    id: config.id,
    providerName: config.providerName,
    modelId: config.modelId,
    keySet: config.encryptedKey.length > 0,
    usageType: config.usageType as 'embedding' | 'processing',
    isActive: config.isActive,
    userId: config.userId,
    createdAt: config.createdAt.toISOString(),
    updatedAt: config.updatedAt.toISOString(),
  };
}

function createProvider(providerName: string, apiKey: string, modelId: string): AIProvider {
  switch (providerName) {
    case 'gemini':
      return new GeminiProvider(apiKey, modelId);
    case 'openrouter':
      return new OpenRouterProvider(apiKey, modelId);
    default:
      throw new ValidationError(`Unsupported provider: ${providerName}`);
  }
}

export async function listConfigs(userId: string): Promise<AIModelConfigResponse[]> {
  const configs = await prisma.aIModelConfig.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
  });
  return configs.map(toConfigResponse);
}

export async function createConfig(
  userId: string,
  input: CreateAIModelConfigInput
): Promise<AIModelConfigResponse> {
  if (!SUPPORTED_PROVIDERS.includes(input.providerName)) {
    throw new ValidationError(
      `Unsupported provider: ${input.providerName}. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
    );
  }

  if (!input.modelId || !input.modelId.trim()) {
    throw new ValidationError('modelId is required');
  }

  if (!input.apiKey || !input.apiKey.trim()) {
    throw new ValidationError('apiKey is required');
  }

  const encryptedKey = encrypt(input.apiKey);

  const config = await prisma.$transaction(async (tx) => {
    await tx.aIModelConfig.updateMany({
      where: {
        userId,
        usageType: input.usageType,
        isActive: true,
      },
      data: { isActive: false },
    });

    return tx.aIModelConfig.create({
      data: {
        providerName: input.providerName,
        modelId: input.modelId.trim(),
        encryptedKey,
        usageType: input.usageType,
        isActive: true,
        userId,
      },
    });
  });

  return toConfigResponse(config);
}

export async function updateConfig(
  configId: string,
  userId: string,
  input: UpdateAIModelConfigInput
): Promise<AIModelConfigResponse> {
  const existing = await prisma.aIModelConfig.findUnique({
    where: { id: configId },
  });

  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('AI model configuration not found');
  }

  if (input.providerName !== undefined && !SUPPORTED_PROVIDERS.includes(input.providerName)) {
    throw new ValidationError(
      `Unsupported provider: ${input.providerName}. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
    );
  }

  const data: Record<string, unknown> = {};

  if (input.providerName !== undefined) {
    data.providerName = input.providerName;
  }
  if (input.modelId !== undefined) {
    if (!input.modelId.trim()) {
      throw new ValidationError('modelId cannot be empty');
    }
    data.modelId = input.modelId.trim();
  }
  if (input.apiKey !== undefined) {
    if (!input.apiKey.trim()) {
      throw new ValidationError('apiKey cannot be empty');
    }
    data.encryptedKey = encrypt(input.apiKey);
  }

  const usageType = input.usageType ?? existing.usageType;
  const isActive = input.isActive ?? existing.isActive;

  if (input.usageType !== undefined) {
    data.usageType = input.usageType;
  }

  if (input.isActive !== undefined) {
    data.isActive = input.isActive;
  }

  const config = await prisma.$transaction(async (tx) => {
    // If this config is becoming active, deactivate others of the same usage type first
    if (isActive && (input.isActive === true || input.usageType !== undefined)) {
      await tx.aIModelConfig.updateMany({
        where: {
          userId,
          usageType,
          isActive: true,
          id: { not: configId },
        },
        data: { isActive: false },
      });
    }

    return tx.aIModelConfig.update({
      where: { id: configId },
      data,
    });
  });

  return toConfigResponse(config);
}

export async function deleteConfig(configId: string, userId: string): Promise<void> {
  const existing = await prisma.aIModelConfig.findUnique({
    where: { id: configId },
  });

  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('AI model configuration not found');
  }

  await prisma.aIModelConfig.delete({
    where: { id: configId },
  });
}

export async function getActiveConfig(
  userId: string,
  usageType: 'embedding' | 'processing'
): Promise<AIModelConfigResponse> {
  const config = await prisma.aIModelConfig.findFirst({
    where: {
      userId,
      usageType,
      isActive: true,
    },
  });

  if (!config) {
    throw new ServiceUnavailableError(
      `No active AI model configuration found for usage type "${usageType}". Please configure an AI model for this usage type.`
    );
  }

  return toConfigResponse(config);
}

export async function getActiveProvider(
  userId: string,
  usageType: 'embedding' | 'processing'
): Promise<AIProvider> {
  const config = await prisma.aIModelConfig.findFirst({
    where: {
      userId,
      usageType,
      isActive: true,
    },
  });

  if (!config) {
    throw new ServiceUnavailableError(
      `No active AI model configuration found for usage type "${usageType}". Please configure an AI model for this usage type.`
    );
  }

  const apiKey = decrypt(config.encryptedKey);
  return createProvider(config.providerName, apiKey, config.modelId);
}

const TEST_EMBEDDING_TEXT = 'Reviewdoo connectivity test: verify that this embedding model is reachable.';
const TEST_PROCESSING_COMMENT =
  'This function should validate the user input before saving it to the database to prevent SQL injection.';

/**
 * Performs a live call against the provider for the given config to verify the
 * configured credentials and model actually work. Embedding configs run a real
 * embedding request; processing configs run a real insight extraction request.
 */
export async function testConfig(
  configId: string,
  userId: string
): Promise<TestAIModelConfigResult> {
  const config = await prisma.aIModelConfig.findUnique({
    where: { id: configId },
  });

  if (!config || config.userId !== userId) {
    throw new NotFoundError('AI model configuration not found');
  }

  const apiKey = decrypt(config.encryptedKey);
  const provider = createProvider(config.providerName, apiKey, config.modelId);

  const startedAt = Date.now();

  try {
    if (config.usageType === 'embedding') {
      const embedding = await provider.generateEmbedding(TEST_EMBEDDING_TEXT);
      return {
        ok: true,
        usageType: 'embedding',
        latencyMs: Date.now() - startedAt,
        message: `Embedding generated successfully (${embedding.length} dimensions).`,
        details: { dimensions: embedding.length },
      };
    }

    const insight = await provider.extractInsight(TEST_PROCESSING_COMMENT);
    return {
      ok: true,
      usageType: 'processing',
      latencyMs: Date.now() - startedAt,
      message: 'Processing model responded with a valid structured insight.',
      details: {
        severity: insight.severity,
        category: insight.category,
      },
    };
  } catch (err) {
    return {
      ok: false,
      usageType: config.usageType as 'embedding' | 'processing',
      latencyMs: Date.now() - startedAt,
      message:
        err instanceof Error
          ? err.message
          : 'The model test failed for an unknown reason.',
    };
  }
}
