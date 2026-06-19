export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  encryptionKey: string;
  corsOrigins: string[];
  apiKey: string;
  ingestion: IngestionConfig;
}

export interface IngestionConfig {

  /**
   * Cosine-similarity threshold above which a new comment is merged into an
   * existing checklist.
   */
  dedupSimilarityThreshold: number;
  /**
   * Page size used by the historical fetcher when calling platform search/list
   * endpoints.
   */
  historicalPageSize: number;
  /**
   * Maximum retry attempts for transient errors during the historical fetch
   * loop.
   */
  historicalMaxRetries: number;
  /**
   * Maximum retry attempts for transient errors inside a single pipeline stage
   * (extract, embed, dedup).
   */
  pipelineRetries: number;
  /**
   * Cadence (in minutes) at which the polling scheduler walks tracked authors.
   */
  pollingIntervalMin: number;
  /**
   * Extra lookback (in minutes) added to `Author.lastIngested` when computing a
   * polling cycle's window.
   */
  pollingLookbackBufferMin: number;
  /**
   * Whether the polling scheduler runs at all. Set to `false` for tests/one-off
   * ops.
   */
  pollingEnabled: boolean;
  /**
   * Usernames the Qualification_Gate always treats as bots, in addition to
   * GitHub's own `user.type === 'Bot'` flag and the `[bot]` username suffix.
   * Covers bots that run on a regular GitHub *User* account (e.g. Odoo's
   * `robodoo` mergebot), which carry no machine-readable bot marker. Compared
   * case-insensitively.
   */
  knownBotUsernames: string[];
}

/**
 * Default usernames treated as bots by the Qualification_Gate. `robodoo` is
 * Odoo's mergebot - it posts on a normal User account so neither
 * `commentAuthorIsBot` nor the `[bot]` suffix catches it.
 */
export const DEFAULT_KNOWN_BOT_USERNAMES = ['robodoo'];

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function validateEncryptionKey(key: string): string {
  if (!/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error(
      'ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes for AES-256-GCM)'
    );
  }
  return key;
}

function parseFloatEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return defaultValue;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a finite number, got: ${raw}`);
  }
  return parsed;
}

function parseIntEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return defaultValue;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer, got: ${raw}`);
  }
  return parsed;
}

function parsePositiveIntEnv(name: string, defaultValue: number): number {
  const value = parseIntEnv(name, defaultValue);
  if (value <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${value}`);
  }
  return value;
}

function parseNonNegativeIntEnv(name: string, defaultValue: number): number {
  const value = parseIntEnv(name, defaultValue);
  if (value < 0) {
    throw new Error(`${name} must be zero or a positive integer, got: ${value}`);
  }
  return value;
}

function parseBoolEnv(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`${name} must be a boolean (true/false), got: ${raw}`);
}

/**
 * Parse a comma-separated env var into a deduplicated, lowercased,
 * whitespace-trimmed string list. Falls back to `defaultValue` when unset or
 * empty. Used for `INGESTION_KNOWN_BOT_USERNAMES`.
 */
function parseStringListEnv(name: string, defaultValue: string[]): string[] {
  const raw = process.env[name];
  if (raw === undefined || raw === '') {
    return defaultValue;
  }
  const items = raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(items));
}

function loadIngestionConfig(): IngestionConfig {
  const dedupSimilarityThreshold = parseFloatEnv('INGESTION_DEDUP_SIMILARITY_THRESHOLD', 0.92);
  if (!(dedupSimilarityThreshold > 0 && dedupSimilarityThreshold < 1)) {
    throw new Error(
      `INGESTION_DEDUP_SIMILARITY_THRESHOLD must be strictly between 0 and 1, got: ${dedupSimilarityThreshold}`
    );
  }

  return {
    dedupSimilarityThreshold,
    historicalPageSize: parsePositiveIntEnv('INGESTION_HISTORICAL_PAGE_SIZE', 100),
    historicalMaxRetries: parseNonNegativeIntEnv('INGESTION_HISTORICAL_MAX_RETRIES', 3),
    pipelineRetries: parseNonNegativeIntEnv('INGESTION_PIPELINE_RETRIES', 3),
    pollingIntervalMin: parsePositiveIntEnv('INGESTION_POLLING_INTERVAL_MIN', 10),
    pollingLookbackBufferMin: parseNonNegativeIntEnv('INGESTION_POLLING_LOOKBACK_BUFFER_MIN', 60),
    pollingEnabled: parseBoolEnv('INGESTION_POLLING_ENABLED', true),
    knownBotUsernames: parseStringListEnv(
      'INGESTION_KNOWN_BOT_USERNAMES',
      DEFAULT_KNOWN_BOT_USERNAMES,
    ),
  };
}

export function loadConfig(): Config {
  const corsOriginsRaw = process.env.CORS_ORIGINS || 'http://localhost:5173';

  return {
    port: parseInt(process.env.PORT || '5000', 10),
    databaseUrl: requireEnv('DATABASE_URL'),
    jwtSecret: requireEnv('JWT_SECRET'),
    encryptionKey: validateEncryptionKey(requireEnv('ENCRYPTION_KEY')),
    corsOrigins: corsOriginsRaw.split(',').map((origin) => origin.trim()).filter(Boolean),
    apiKey: process.env.API_KEY || '',
    ingestion: loadIngestionConfig(),
  };
}

let _config: Config | undefined;

export function getConfig(): Config {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}
