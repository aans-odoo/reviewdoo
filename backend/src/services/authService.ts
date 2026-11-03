import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { signToken, verifyToken as verifyJwt, JwtPayload } from '../utils/jwt.js';
import { hashPassword, comparePassword } from '../utils/password.js';
import { UnauthorizedError, ForbiddenError, ValidationError, NotFoundError } from '../utils/errors.js';
import { sendPasswordResetEmail } from './smtpService.js';
import type { UserInfo } from '../types/api.js';

const prisma = new PrismaClient();

const tokenBlacklist = new Set<string>();
const RESET_TOKEN_EXPIRY_HOURS = 1;

function toUserInfo(user: { id: string; email: string; name: string; role: string; avatarUrl: string }): UserInfo {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role as UserInfo['role'],
    avatarUrl: user.avatarUrl,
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

/** Public demo login never accepts an account identifier or password. */
export async function loginAsGuest(): Promise<{ token: string; user: UserInfo }> {
  const user = await prisma.user.findUnique({ where: { email: 'guest@example.com' } });
  if (!user || !user.isActive || user.role !== 'guest') {
    throw new ForbiddenError('Guest access is unavailable. Please contact an administrator.');
  }
  return { token: signToken({ id: user.id, email: user.email, name: user.name, role: user.role }), user: toUserInfo(user) };
}

export async function logout(token: string): Promise<void> {
  tokenBlacklist.add(token);
}

export async function validateInviteToken(inviteToken: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { inviteToken } });

  if (!user || !user.inviteToken) {
    throw new ValidationError('Invalid invite token');
  }

  if (user.inviteExpiresAt && user.inviteExpiresAt < new Date()) {
    throw new ValidationError('Invite token has expired');
  }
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

  if (!user || !user.isActive || (decoded.role === 'guest' && user.role !== 'guest')) {
    throw new UnauthorizedError('Invalid or expired token');
  }

  return toUserInfo(user);
}

export { tokenBlacklist as _tokenBlacklistForTesting };

export async function updateProfile(
  userId: string,
  updates: { name?: string; avatarUrl?: string }
): Promise<UserInfo> {
  const data: Record<string, string> = {};
  if (updates.name !== undefined) data.name = updates.name;
  if (updates.avatarUrl !== undefined) data.avatarUrl = updates.avatarUrl;

  const updated = await prisma.user.update({
    where: { id: userId },
    data,
  });

  return toUserInfo(updated);
}

export async function requestPasswordReset(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  
  if (!user) {
    throw new NotFoundError(`User with id "${userId}" not found`);
  }

  if (!user.isActive) {
    throw new ValidationError('Cannot reset password for inactive user');
  }

  const resetToken = crypto.randomUUID();
  const resetTokenExpiresAt = new Date();
  resetTokenExpiresAt.setHours(resetTokenExpiresAt.getHours() + RESET_TOKEN_EXPIRY_HOURS);

  await prisma.user.update({
    where: { id: userId },
    data: {
      resetToken,
      resetTokenExpiresAt,
    },
  });

  await sendPasswordResetEmail(user.email, user.name, resetToken);
}

export async function requestPasswordResetByEmail(email: string): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email } });
  
  // Don't reveal if user exists or not for security
  if (!user || !user.isActive || user.role === 'guest') {
    return;
  }

  const resetToken = crypto.randomUUID();
  const resetTokenExpiresAt = new Date();
  resetTokenExpiresAt.setHours(resetTokenExpiresAt.getHours() + RESET_TOKEN_EXPIRY_HOURS);

  await prisma.user.update({
    where: { id: user.id },
    data: {
      resetToken,
      resetTokenExpiresAt,
    },
  });

  await sendPasswordResetEmail(user.email, user.name, resetToken);
}

export async function resetPassword(resetToken: string, newPassword: string): Promise<{ token: string; user: UserInfo }> {
  const user = await prisma.user.findUnique({ where: { resetToken } });

  if (!user || !user.resetToken) {
    throw new ValidationError('Invalid reset token');
  }

  if (user.resetTokenExpiresAt && user.resetTokenExpiresAt < new Date()) {
    throw new ValidationError('Reset token has expired');
  }

  if (!user.isActive) {
    throw new ValidationError('Account is not active');
  }

  const passwordHash = await hashPassword(newPassword);

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: {
      passwordHash,
      resetToken: null,
      resetTokenExpiresAt: null,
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
