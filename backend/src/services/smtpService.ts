import { PrismaClient } from '@prisma/client';
import nodemailer from 'nodemailer';
import { encrypt, decrypt } from '../utils/encryption.js';
import { getConfig } from '../config/index.js';
import { NotFoundError } from '../utils/errors.js';
import type { SmtpConfigInput, SmtpConfigResponse } from '../types/api.js';

const prisma = new PrismaClient();

function toSmtpConfigResponse(config: {
  id: string;
  host: string;
  port: number;
  username: string;
  encryptedPassword: string;
  fromEmail: string;
  fromName: string;
}): SmtpConfigResponse {
  return {
    id: config.id,
    host: config.host,
    port: config.port,
    username: config.username,
    passwordSet: config.encryptedPassword.length > 0,
    fromEmail: config.fromEmail,
    fromName: config.fromName,
  };
}

export async function getSmtpConfig(): Promise<SmtpConfigResponse | null> {
  const config = await prisma.smtpConfig.findFirst();
  if (!config) return null;
  return toSmtpConfigResponse(config);
}

export async function upsertSmtpConfig(input: SmtpConfigInput): Promise<SmtpConfigResponse> {
  const encryptedPassword = encrypt(input.password);

  const existing = await prisma.smtpConfig.findFirst();

  const config = existing
    ? await prisma.smtpConfig.update({
        where: { id: existing.id },
        data: {
          host: input.host,
          port: input.port,
          username: input.username,
          encryptedPassword,
          fromEmail: input.fromEmail,
          fromName: input.fromName,
        },
      })
    : await prisma.smtpConfig.create({
        data: {
          host: input.host,
          port: input.port,
          username: input.username,
          encryptedPassword,
          fromEmail: input.fromEmail,
          fromName: input.fromName,
        },
      });

  return toSmtpConfigResponse(config);
}

function createTransport(config: {
  host: string;
  port: number;
  username: string;
  encryptedPassword: string;
}) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: {
      user: config.username,
      pass: decrypt(config.encryptedPassword),
    },
  });
}

export async function sendTestEmail(
  recipientEmail: string
): Promise<{ success: boolean; error?: string }> {
  const config = await prisma.smtpConfig.findFirst();
  if (!config) {
    return { success: false, error: 'SMTP is not configured' };
  }

  try {
    const transport = createTransport(config);
    await transport.sendMail({
      from: `"${config.fromName}" <${config.fromEmail}>`,
      to: recipientEmail,
      subject: 'Reviewdoo — Test Email',
      text: 'This is a test email from Reviewdoo. If you received this, your SMTP configuration is working correctly.',
      html: '<p>This is a test email from <strong>Reviewdoo</strong>.</p><p>If you received this, your SMTP configuration is working correctly.</p>',
    });
    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error sending test email';
    return { success: false, error: message };
  }
}

export async function sendInviteEmail(
  recipientEmail: string,
  recipientName: string,
  inviteToken: string
): Promise<void> {
  const config = await prisma.smtpConfig.findFirst();
  if (!config) {
    throw new NotFoundError('SMTP is not configured. Configure SMTP settings before sending invitations.');
  }

  const corsOrigins = getConfig().corsOrigins;
  const baseUrl = corsOrigins[0] || 'http://localhost:5173';
  const setupUrl = `${baseUrl}/setup?token=${encodeURIComponent(inviteToken)}`;

  const transport = createTransport(config);
  await transport.sendMail({
    from: `"${config.fromName}" <${config.fromEmail}>`,
    to: recipientEmail,
    subject: 'You have been invited to Reviewdoo',
    text: `Hello ${recipientName},\n\nYou have been invited to join Reviewdoo. Please click the link below to set up your account:\n\n${setupUrl}\n\nThis invitation will expire in 48 hours.\n\nBest regards,\n${config.fromName}`,
    html: [
      `<p>Hello ${recipientName},</p>`,
      '<p>You have been invited to join <strong>Reviewdoo</strong>.</p>',
      `<p>Please click the link below to set up your account:</p>`,
      `<p><a href="${setupUrl}">Set Up Your Account</a></p>`,
      '<p>This invitation will expire in 48 hours.</p>',
      `<p>Best regards,<br/>${config.fromName}</p>`,
    ].join('\n'),
  });
}

export async function sendPasswordResetEmail(
  recipientEmail: string,
  recipientName: string,
  resetToken: string
): Promise<void> {
  const config = await prisma.smtpConfig.findFirst();
  if (!config) {
    throw new NotFoundError('SMTP is not configured. Configure SMTP settings before sending password reset emails.');
  }

  const corsOrigins = getConfig().corsOrigins;
  const baseUrl = corsOrigins[0] || 'http://localhost:5173';
  const resetUrl = `${baseUrl}/reset-password?token=${encodeURIComponent(resetToken)}`;

  const transport = createTransport(config);
  await transport.sendMail({
    from: `"${config.fromName}" <${config.fromEmail}>`,
    to: recipientEmail,
    subject: 'Reset Your Reviewdoo Password',
    text: `Hello ${recipientName},\n\nYou requested to reset your password for Reviewdoo. Please click the link below to reset your password:\n\n${resetUrl}\n\nThis link will expire in 1 hour.\n\nIf you did not request this password reset, please ignore this email.\n\nBest regards,\n${config.fromName}`,
    html: [
      `<p>Hello ${recipientName},</p>`,
      '<p>You requested to reset your password for <strong>Reviewdoo</strong>.</p>',
      `<p>Please click the link below to reset your password:</p>`,
      `<p><a href="${resetUrl}">Reset Your Password</a></p>`,
      '<p>This link will expire in 1 hour.</p>',
      '<p>If you did not request this password reset, please ignore this email.</p>',
      `<p>Best regards,<br/>${config.fromName}</p>`,
    ].join('\n'),
  });
}
