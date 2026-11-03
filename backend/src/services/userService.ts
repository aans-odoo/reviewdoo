import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { getSmtpConfig, sendInviteEmail } from './smtpService.js';
import { deleteKeysOwnedBy } from './keyPoolService.js';
import { ConflictError, NotFoundError, ValidationError, ServiceUnavailableError } from '../utils/errors.js';
import type { CreateUserInput, UpdateUserInput } from '../types/api.js';

const prisma = new PrismaClient();

const INVITE_TOKEN_EXPIRY_HOURS = 48;

function generateInviteToken(): string {
  return crypto.randomUUID();
}

function getInviteExpiry(): Date {
  const expiry = new Date();
  expiry.setHours(expiry.getHours() + INVITE_TOKEN_EXPIRY_HOURS);
  return expiry;
}

export async function createUser(input: CreateUserInput, createdByUserId: string) {
  const smtpConfig = await getSmtpConfig();
  if (!smtpConfig) {
    throw new ServiceUnavailableError('SMTP must be configured before inviting users');
  }

  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new ConflictError(`A user with email "${input.email}" already exists`);
  }

  const inviteToken = generateInviteToken();
  const inviteExpiresAt = getInviteExpiry();

  const user = await prisma.user.create({
    data: {
      email: input.email,
      name: input.name,
      role: input.role,
      isActive: false,
      inviteToken,
      inviteExpiresAt,
      ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}),
    },
  });

  await sendInviteEmail(user.email, user.name, inviteToken);

  return user;
}

export async function listUsers() {
  return prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
  });
}

export async function updateUser(userId: string, updates: UpdateUserInput) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError(`User with id "${userId}" not found`);
  }

  // Check for email conflicts if email is being updated
  if (updates.email && updates.email !== user.email) {
    const existing = await prisma.user.findUnique({ where: { email: updates.email } });
    if (existing) {
      throw new ConflictError(`A user with email "${updates.email}" already exists`);
    }
  }

  // Prevent removing the last admin
  const demotingAdmin = user.role === 'admin' && updates.role !== undefined && updates.role !== 'admin';
  const deactivatingAdmin = user.role === 'admin' && updates.isActive === false;

  if (demotingAdmin || deactivatingAdmin) {
    const adminCount = await prisma.user.count({
      where: { role: 'admin', isActive: true },
    });
    if (adminCount <= 1) {
      throw new ValidationError(
        'Cannot remove the last admin. Promote another user to admin first.'
      );
    }
  }

  const data: Record<string, unknown> = {};
  if (updates.email !== undefined) {
    data.email = updates.email;
  }
  if (updates.name !== undefined) {
    data.name = updates.name;
  }
  if (updates.role !== undefined) {
    data.role = updates.role;
  }
  if (updates.isActive !== undefined) {
    data.isActive = updates.isActive;
  }
  if (updates.avatarUrl !== undefined) {
    data.avatarUrl = updates.avatarUrl;
  }

  // Deactivation removes the user's pooled Gemini keys atomically with the update (Req 4.8)
  if (updates.isActive === false) {
    return prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data,
      });
      await deleteKeysOwnedBy(tx, userId);
      return updated;
    });
  }

  return prisma.user.update({
    where: { id: userId },
    data,
  });
}

export async function resendInvite(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError(`User with id "${userId}" not found`);
  }

  if (user.isActive) {
    throw new ValidationError('Cannot resend invite to an active user');
  }

  const smtpConfig = await getSmtpConfig();
  if (!smtpConfig) {
    throw new ServiceUnavailableError('SMTP must be configured before sending invitations');
  }

  const inviteToken = generateInviteToken();
  const inviteExpiresAt = getInviteExpiry();

  await prisma.user.update({
    where: { id: userId },
    data: {
      inviteToken,
      inviteExpiresAt,
    },
  });

  await sendInviteEmail(user.email, user.name, inviteToken);
}

export async function deleteUser(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError(`User with id "${userId}" not found`);
  }

  // Prevent deleting the last admin
  if (user.role === 'admin' && user.isActive) {
    const adminCount = await prisma.user.count({
      where: { role: 'admin', isActive: true },
    });
    if (adminCount <= 1) {
      throw new ValidationError(
        'Cannot delete the last admin. Promote another user to admin first.'
      );
    }
  }

  // Pooled keys are removed by the GeminiPoolKey.owner FK (onDelete: Cascade) (Req 4.8)
  await prisma.user.delete({
    where: { id: userId },
  });
}
