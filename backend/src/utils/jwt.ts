import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getConfig } from '../config/index.js';

export interface JwtPayload {
  id: string;
  email: string;
  name: string;
  role: string;
}

const TOKEN_EXPIRATION = 60 * 60 * 24 * 30 * 3; // 3 months;

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, getConfig().jwtSecret, { expiresIn: TOKEN_EXPIRATION, jwtid: randomUUID() });
}

export function verifyToken(token: string): JwtPayload {
  const decoded = jwt.verify(token, getConfig().jwtSecret) as JwtPayload & jwt.JwtPayload;
  return {
    id: decoded.id,
    email: decoded.email,
    name: decoded.name,
    role: decoded.role,
  };
}
