import { PrismaClient } from '@prisma/client';
import { signToken, verifyToken as verifyJwt, JwtPayload } from '../utils/jwt.js';
import { hashPassword, comparePassword } from '../utils/password.js';
import { UnauthorizedError, ForbiddenError, ValidationError } from '../utils/errors.js';
import type { UserInfo } from '../types/api.js';

const prisma = new PrismaClient();

const tokenBlacklist = new Set<string>();

function toUserInfo(user: { id: string; email: string; name: string; role: string }): UserInfo {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role as UserInfo['role'],
  };
}

export async function login(
  email: string,
  password: string
): Promise<{ token: string; user: UserInfo }> {
  const user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    throw new UnauthorizedError('Invalid credentials');
  }

  if (!user.isActive) {
    throw new ForbiddenError('Account is deactivated');
  }

  if (!user.passwordHash) {
    throw new UnauthorizedError('Invalid credentials');
  }

  const valid = await comparePassword(password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid credentials');
  }

  const userInfo = toUserInfo(user);
  const payload: JwtPayload = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  };
  const token = signToken(payload);

  return { token, user: userInfo };
}

export async function logout(token: string): Promise<void> {
  tokenBlacklist.add(token);
}

export async function setupAccount(
  inviteToken: string,
  password: string
): Promise<{ token: string; user: UserInfo }> {
  const user = await prisma.user.findUnique({ where: { inviteToken } });

  if (!user || !user.inviteToken) {
    throw new ValidationError('Invalid invite token');
  }

  if (user.inviteExpiresAt && user.inviteExpiresAt < new Date()) {
    throw new ValidationError('Invite token has expired');
  }

  if (password.length < 8) {
    throw new ValidationError('Password must be at least 8 characters');
  }

  const passwordHash = await hashPassword(password);

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      isActive: true,
      inviteToken: null,
      inviteExpiresAt: null,
    },
  });

  const userInfo = toUserInfo(updated);
  const payload: JwtPayload = {
    id: updated.id,
    email: updated.email,
    name: updated.name,
    role: updated.role,
  };
  const token = signToken(payload);

  return { token, user: userInfo };
}

export async function verifyToken(token: string): Promise<UserInfo> {
  let decoded: JwtPayload;
  try {
    decoded = verifyJwt(token);
  } catch {
    throw new UnauthorizedError('Invalid or expired token');
  }

  if (tokenBlacklist.has(token)) {
    throw new UnauthorizedError('Token has been invalidated');
  }

  const user = await prisma.user.findUnique({ where: { id: decoded.id } });

  if (!user || !user.isActive) {
    throw new UnauthorizedError('Invalid or expired token');
  }

  return toUserInfo(user);
}

export { tokenBlacklist as _tokenBlacklistForTesting };
