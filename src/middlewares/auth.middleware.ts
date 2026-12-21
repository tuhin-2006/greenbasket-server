import type { NextFunction, Request, Response } from 'express';
import { User, type IUser, type UserRole } from '../models/User.js';
import { ACCESS_COOKIE, verifyAccessToken } from '../utils/auth.js';

export interface AuthRequest extends Request {
  user?: IUser;
}

export async function authenticate(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const bearer = req.headers.authorization;
    const headerToken = bearer?.startsWith('Bearer ') ? bearer.slice(7) : null;
    const token = (req.cookies?.[ACCESS_COOKIE] as string | undefined) || headerToken;

    if (!token) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    const decoded = verifyAccessToken(token);
    const user = await User.findById(decoded.userId);

    if (!user) {
      res.status(401).json({ success: false, message: 'User account not found.' });
      return;
    }

    if (user.status === 'suspended') {
      res.status(403).json({
        success: false,
        message: 'Your account has been suspended. Please contact support.',
      });
      return;
    }

    if (user.status === 'pending') {
      res.status(403).json({
        success: false,
        message: 'Your Store Manager account is awaiting Admin approval.',
      });
      return;
    }

    req.user = user;
    next();
  } catch {
    res.status(401).json({ success: false, message: 'Invalid or expired access token.' });
  }
}

export function authorizeRoles(...roles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Authentication required.' });
      return;
    }

    if (!roles.includes(req.user.role)) {
      res.status(403).json({
        success: false,
        message: 'You do not have permission to access this resource.',
      });
      return;
    }

    next();
  };
}
