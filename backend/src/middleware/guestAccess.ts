import type { Request } from 'express';
import { ForbiddenError } from '../utils/errors.js';

/** Demo sessions may browse and search, but cannot change application data. */
export function guestWriteError(req: Pick<Request, 'user' | 'method' | 'originalUrl'>): ForbiddenError | undefined {
  if (req.user?.role !== 'guest' || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '');
  if (req.method === 'POST' && [
    '/api/v1/auth/logout',
    '/api/v1/review-checklists/semantic-search',
  ].includes(path)) return;

  if (path.startsWith('/api/v1/review-checklists')) {
    const action = path.includes('/references')
      ? req.method === 'DELETE' ? 'remove checklist references' : 'add checklist references'
      : path.endsWith('/import') ? 'import checklists'
      : req.method === 'DELETE' ? 'delete checklists'
      : req.method === 'POST' ? 'create checklists' : 'edit checklists';
    return new ForbiddenError(`Guest users cannot ${action}.`);
  }
  const feature = path.split('/')[3];
  const action = req.method === 'DELETE' ? 'delete' : req.method === 'POST' ? 'create' : 'edit';
  const featureNames: Record<string, string> = {
    'ai-keys': 'AI keys',
    categories: 'categories',
    users: 'users',
  };
  let message = featureNames[feature] ? `${action} ${featureNames[feature]}` : 'perform this action';
  if (path === '/api/v1/auth/profile') message = 'edit profiles';
  if (feature === 'app-settings') message = 'edit app settings';
  if (feature === 'smtp-config') message = 'edit SMTP settings';
  if (feature === 'ai-keys' && path.endsWith('/recheck')) message = 'recheck AI keys';
  if (feature === 'ai-keys' && path.endsWith('/indexer/run')) message = 'run the indexer';
  if (feature === 'users' && path.endsWith('/resend-invite')) message = 'resend invitations';
  if (feature === 'users' && path.endsWith('/reset-password')) message = 'reset user passwords';
  return new ForbiddenError(`Guest users cannot ${message}.`);
}
