import type { PlatformAdapter } from './types.js';
import { gitHubAdapter } from './github/index.js';

const adapters = new Map<string, PlatformAdapter>([
  ['github', gitHubAdapter],
]);

export function getAdapter(platform: string): PlatformAdapter {
  const a = adapters.get(platform);
  if (!a) throw new Error(`No platform adapter registered for "${platform}"`);
  return a;
}
