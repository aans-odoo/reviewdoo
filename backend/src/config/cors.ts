import type { CorsOptions } from 'cors';
import { getConfig } from './index.js';

export function getCorsOptions(): CorsOptions {
  return {
    origin: getConfig().corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  };
}
