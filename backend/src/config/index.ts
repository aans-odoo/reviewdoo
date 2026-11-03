import { loadEnvFile } from 'node:process';
import { resolve } from 'node:path';

// Both src/config and dist/config resolve to the backend's .env file.
// Node preserves variables already supplied by the runtime environment.
try {
  loadEnvFile(resolve(__dirname, '../../.env'));
} catch (error) {
  // Deployments may supply all configuration without an .env file.
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  encryptionKey: string;
  corsOrigins: string[];
  apiKey: string;
  frontendUrl: string;
}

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

export function loadConfig(): Config {
  const corsOriginsRaw = process.env.CORS_ORIGINS || 'http://localhost:5173';

  return {
    port: parseInt(process.env.PORT || '5000', 10),
    databaseUrl: requireEnv('DATABASE_URL'),
    jwtSecret: requireEnv('JWT_SECRET'),
    encryptionKey: validateEncryptionKey(requireEnv('ENCRYPTION_KEY')),
    corsOrigins: corsOriginsRaw.split(',').map((origin) => origin.trim()).filter(Boolean),
    apiKey: process.env.API_KEY || '',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  };
}

let _config: Config | undefined;

export function getConfig(): Config {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}
