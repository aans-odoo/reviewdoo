import type { UserInfo } from './api.js';

declare global {
  namespace Express {
    interface Request {
      user?: UserInfo;
    }
  }
}
