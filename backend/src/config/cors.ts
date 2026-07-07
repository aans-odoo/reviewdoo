import type { CorsOptions } from 'cors';
import { getConfig } from './index.js';

export function getCorsOptions(): CorsOptions {
  return {
    origin: getConfig().corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  };
}
