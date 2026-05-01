import { describe, it, expect, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { signToken, verifyToken, type JwtPayload } from './jwt.js';

const TEST_JWT_SECRET = 'test-jwt-secret-for-unit-tests';

vi.mock('../config/index.js', () => ({
  getConfig: () => ({
    jwtSecret: TEST_JWT_SECRET,
  }),
}));

const samplePayload: JwtPayload = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  email: 'user@example.com',
  name: 'Test User',
  role: 'member',
};

describe('jwt', () => {
  describe('signToken', () => {
    it('returns a valid JWT string', () => {
      const token = signToken(samplePayload);
      expect(typeof token).toBe('string');
      expect(token.split('.')).toHaveLength(3);
    });

    it('embeds the payload fields in the token', () => {
      const token = signToken(samplePayload);
      const decoded = jwt.decode(token) as Record<string, unknown>;
      expect(decoded.id).toBe(samplePayload.id);
      expect(decoded.email).toBe(samplePayload.email);
      expect(decoded.name).toBe(samplePayload.name);
      expect(decoded.role).toBe(samplePayload.role);
    });

    it('sets a 24-hour expiration', () => {
      const token = signToken(samplePayload);
      const decoded = jwt.decode(token) as Record<string, unknown>;
      const iat = decoded.iat as number;
      const exp = decoded.exp as number;
      expect(exp - iat).toBe(24 * 60 * 60);
    });
  });

  describe('verifyToken', () => {
    it('returns the original payload fields', () => {
      const token = signToken(samplePayload);
      const result = verifyToken(token);
      expect(result).toEqual(samplePayload);
    });

    it('throws on an invalid token', () => {
      expect(() => verifyToken('invalid.token.value')).toThrow();
    });

    it('throws on a token signed with a different secret', () => {
      const token = jwt.sign(samplePayload, 'wrong-secret');
      expect(() => verifyToken(token)).toThrow();
    });

    it('throws on an expired token', () => {
      const token = jwt.sign(samplePayload, TEST_JWT_SECRET, { expiresIn: '-1s' });
      expect(() => verifyToken(token)).toThrow();
    });

    it('does not leak extra JWT fields into the returned payload', () => {
      const token = signToken(samplePayload);
      const result = verifyToken(token);
      expect(Object.keys(result).sort()).toEqual(['email', 'id', 'name', 'role']);
    });
  });
});
