import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createUser, listUsers, updateUser, resendInvite, deleteUser } from '../../services/userService.js';
import { authMiddleware } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validateBody } from '../../middleware/validation.js';
import type { CreateUserInput, UpdateUserInput } from '../../types/api.js';

const router = Router();

router.use(authMiddleware);
router.use(requireRole('admin'));

function validateCreateUserBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b || typeof b.email !== 'string' || !b.email.trim()) return 'email is required';
  if (typeof b.name !== 'string' || !b.name.trim()) return 'name is required';
  if (b.role !== 'admin' && b.role !== 'member' && b.role !== 'guest') return 'role must be "admin", "member", or "guest"';
  if (b.avatarUrl !== undefined && typeof b.avatarUrl !== 'string') return 'avatarUrl must be a string';
  return null;
}

function validateUpdateUserBody(body: unknown): string | null {
  const b = body as Record<string, unknown>;
  if (!b) return 'Request body is required';
  if (b.email !== undefined && (typeof b.email !== 'string' || !b.email.trim())) {
    return 'email must be a non-empty string';
  }
  if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) {
    return 'name must be a non-empty string';
  }
  if (b.role !== undefined && b.role !== 'admin' && b.role !== 'member' && b.role !== 'guest') {
    return 'role must be "admin", "member", or "guest"';
  }
  if (b.isActive !== undefined && typeof b.isActive !== 'boolean') {
    return 'isActive must be a boolean';
  }
  if (b.avatarUrl !== undefined && typeof b.avatarUrl !== 'string') {
    return 'avatarUrl must be a string';
  }
  if (b.email === undefined && b.name === undefined && b.role === undefined && b.isActive === undefined && b.avatarUrl === undefined) {
    return 'At least one of email, name, role, isActive, or avatarUrl must be provided';
  }
  return null;
}

router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const users = await listUsers();
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

router.post('/', validateBody(validateCreateUserBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = req.body as CreateUserInput;
    const user = await createUser(input, req.user!.id);
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', validateBody(validateUpdateUserBody), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const updates = req.body as UpdateUserInput;
    const user = await updateUser(req.params.id as string, updates);
    res.json({ user });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reinvite', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await resendInvite(req.params.id as string);
    res.json({ message: 'Invitation re-sent successfully' });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await deleteUser(req.params.id as string);
    res.json({ message: 'User deleted successfully' });
  } catch (err) {
    next(err);
  }
});

export default router;
