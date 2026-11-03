import { beforeEach, describe, expect, it, vi } from 'vitest';
const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => ({ user: { findUnique } })) }));
vi.mock('../config/index.js', () => ({ getConfig: () => ({ jwtSecret: 'guest-test-secret' }) }));
vi.mock('./smtpService.js', () => ({ sendPasswordResetEmail: vi.fn() }));
import { loginAsGuest, logout, verifyToken, _tokenBlacklistForTesting } from './authService.js';
const guest = { id: 'guest-id', email: 'guest@example.com', name: 'Guest', role: 'guest', isActive: true, avatarUrl: '' };

beforeEach(() => {
  vi.clearAllMocks();
  _tokenBlacklistForTesting.clear();
  findUnique.mockResolvedValue(guest);
});

describe('demo guest sessions', () => {
  it('logs in without credentials and verifies the persisted guest role', async () => {
    const result = await loginAsGuest();
    expect(result.user.role).toBe('guest');
    expect(await verifyToken(result.token)).toEqual(result.user);
    expect(findUnique).toHaveBeenCalledWith({ where: { email: 'guest@example.com' } });
  });
  it.each([null, { ...guest, isActive: false }, { ...guest, role: 'admin' }, { ...guest, role: 'member' }])('refuses missing, disabled, or privileged demo accounts: %s', async user => {
    findUnique.mockResolvedValue(user);
    await expect(loginAsGuest()).rejects.toThrow('Guest access is unavailable');
  });
  it('logging out one visitor does not invalidate another guest session', async () => {
    const first = await loginAsGuest();
    const second = await loginAsGuest();
    expect(first.token).not.toBe(second.token);
    await logout(first.token);
    await expect(verifyToken(first.token)).rejects.toThrow();
    await expect(verifyToken(second.token)).resolves.toEqual(second.user);
  });
  it('cannot upgrade an existing public guest token by promoting the account', async () => {
    const { token } = await loginAsGuest();
    findUnique.mockResolvedValue({ ...guest, role: 'admin' });
    await expect(verifyToken(token)).rejects.toThrow();
  });
});
