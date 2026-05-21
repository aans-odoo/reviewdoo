import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  getConfig,
  upsertConfig,
  getAdapterRequestContext,
} from '../../services/ingestionGitHubConfigService.js';
import type {
  IngestionGitHubConfigInput,
  IngestionGitHubCredentialKind,
} from '../../services/ingestionGitHubConfigService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import { getAdapter } from '../../platforms/registry.js';
import type { AdapterRequestContext } from '../../platforms/types.js';

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

const SUPPORTED_CREDENTIAL_KINDS: readonly IngestionGitHubCredentialKind[] = [
  'pat',
  'app_installation',
];

function validateAllowedScopes(value: unknown): string | null {
  if (!Array.isArray(value)) return 'allowedScopes must be an array';
  for (const scope of value) {
    if (typeof scope !== 'string' || !scope.trim()) {
      return 'allowedScopes entries must be non-empty strings';
    }
  }
  return null;
}

function validateUpsertBody(body: unknown): string | null {
  const b = body as Record<string, unknown> | null | undefined;
  if (!b) return 'Request body is required';
  if (
    typeof b.credentialKind !== 'string' ||
    !SUPPORTED_CREDENTIAL_KINDS.includes(b.credentialKind as IngestionGitHubCredentialKind)
  ) {
    return `credentialKind must be one of: ${SUPPORTED_CREDENTIAL_KINDS.join(', ')}`;
  }
  if (typeof b.credential !== 'string' || !b.credential.trim()) {
    return 'credential is required';
  }
  const scopesError = validateAllowedScopes(b.allowedScopes);
  if (scopesError) return scopesError;
  return null;
}

function validateTestBody(body: unknown): string | null {
  const b = (body ?? {}) as Record<string, unknown>;
  // All fields optional - fall back to stored config if nothing provided.
  if (b.credentialKind !== undefined) {
    if (
      typeof b.credentialKind !== 'string' ||
      !SUPPORTED_CREDENTIAL_KINDS.includes(b.credentialKind as IngestionGitHubCredentialKind)
    ) {
      return `credentialKind must be one of: ${SUPPORTED_CREDENTIAL_KINDS.join(', ')}`;
    }
  }
  if (b.credential !== undefined) {
    if (typeof b.credential !== 'string' || !b.credential.trim()) {
      return 'credential must be a non-empty string';
    }
  }
  if (b.allowedScopes !== undefined) {
    const scopesError = validateAllowedScopes(b.allowedScopes);
    if (scopesError) return scopesError;
  }
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const config = await getConfig();
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

router.put('/', validateBody(validateUpsertBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as IngestionGitHubConfigInput;
    const config = await upsertConfig(input);
    res.json({ config });
  } catch (err) {
    next(err);
  }
});

/**
 * Re-runs `validateCredential` so admins can confirm a credential before
 * saving. If the request body provides a credential, it is used directly
 * (no persistence); otherwise the stored config is used.
 */
router.post('/test', validateBody(validateTestBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = (req.body ?? {}) as Partial<IngestionGitHubConfigInput>;
    const adapter = getAdapter('github');

    let ctx: AdapterRequestContext;
    if (typeof body.credential === 'string' && body.credential.trim()) {
      ctx = {
        credential: body.credential,
        allowedScopes: Array.isArray(body.allowedScopes) ? [...body.allowedScopes] : [],
      };
    } else {
      ctx = await getAdapterRequestContext();
    }

    const result = await adapter.validateCredential(ctx);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export default router;
