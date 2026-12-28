import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import type { AuthRequest } from '../middlewares/auth.middleware.js';
import { User } from '../models/User.js';
import { sendPasswordResetEmail } from '../services/email.service.js';
import {
  clearAuthCookies,
  generateRandomToken,
  hashOpaqueToken,
  hashPassword,
  REFRESH_COOKIE,
  sanitizeUser,
  setAuthCookies,
  signAccessToken,
  signRefreshToken,
  verifyPassword,
  verifyRefreshToken,
} from '../utils/auth.js';
import {
  forgotPasswordSchema,
  googleAuthSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../validators/auth.validator.js';

export async function register(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = registerSchema.parse(req.body);
    const existing = await User.findOne({ email: parsed.email });

    if (existing) {
      res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      });
      return;
    }

    const passwordHash = await hashPassword(parsed.password);
    // Security: Store Manager accounts start pending Admin approval
    const status = parsed.role === 'manager' ? 'pending' : 'active';

    const user = await User.create({
      name: parsed.name,
      email: parsed.email,
      avatarUrl: parsed.photoUrl || '',
      passwordHash,
      role: parsed.role,
      status,
      provider: 'local',
      storeName: parsed.role === 'manager' ? parsed.storeName || `${parsed.name}'s Store` : '',
    });

    res.status(201).json({
      success: true,
      message:
        parsed.role === 'manager'
          ? 'Registration submitted! Your Store Manager account is pending Admin approval.'
          : 'Account created successfully! Please sign in.',
      user: sanitizeUser(user),
    });
  } catch (error) {
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = loginSchema.parse(req.body);
    const user = await User.findOne({ email: parsed.email }).select(
      '+passwordHash +refreshTokenHash',
    );

    if (!user || !user.passwordHash) {
      res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
      return;
    }

    const isMatch = await verifyPassword(parsed.password, user.passwordHash);
    if (!isMatch) {
      res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
      return;
    }

    if (user.status === 'suspended') {
      res.status(403).json({
        success: false,
        message: 'Your account has been suspended. Please contact an administrator.',
      });
      return;
    }

    if (user.status === 'pending') {
      res.status(403).json({
        success: false,
        message: 'Your Store Manager account is awaiting Admin approval before sign in.',
      });
      return;
    }

    const payload = { userId: String(user._id), role: user.role, email: user.email };
    const accessToken = signAccessToken(payload);
    const refreshToken = signRefreshToken(payload);

    user.refreshTokenHash = hashOpaqueToken(refreshToken);
    await user.save();

    setAuthCookies(res, accessToken, refreshToken);

    res.status(200).json({
      success: true,
      message: 'Signed in successfully.',
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
    });
  } catch (error) {
    next(error);
  }
}

export async function googleLogin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (!env.googleClientId) {
      res.status(503).json({
        success: false,
        message:
          'Google OAuth is not configured on the server yet. Please add GOOGLE_CLIENT_ID to server/.env.',
      });
      return;
    }

    const parsed = googleAuthSchema.parse(req.body);
    const verifyRes = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(parsed.credential)}`,
    );

    if (!verifyRes.ok) {
      res.status(401).json({ success: false, message: 'Invalid Google ID token.' });
      return;
    }

    const info = (await verifyRes.json()) as {
      aud?: string;
      sub?: string;
      email?: string;
      email_verified?: string;
      name?: string;
      picture?: string;
    };

    if (info.aud !== env.googleClientId || info.email_verified !== 'true' || !info.email) {
      res.status(401).json({
        success: false,
        message: 'Google token verification failed.',
      });
      return;
    }

    const normalizedEmail = info.email.toLowerCase();
    let user = await User.findOne({ email: normalizedEmail }).select('+refreshTokenHash');

    if (!user) {
      // Security: Google OAuth NEVER grants privileged roles (always customer)
      user = await User.create({
        name: info.name || normalizedEmail.split('@')[0],
        email: normalizedEmail,
        avatarUrl: info.picture || '',
        role: 'customer',
        status: 'active',
        provider: 'google',
        googleId: info.sub,
      });
    } else if (user.status !== 'active') {
      res.status(403).json({
        success: false,
        message:
          user.status === 'pending'
            ? 'Your account is pending Admin approval.'
            : 'Your account has been suspended.',
      });
      return;
    }

    const payload = { userId: String(user._id), role: user.role, email: user.email };
    const accessToken = signAccessToken(payload);
    const refreshToken = signRefreshToken(payload);

    user.refreshTokenHash = hashOpaqueToken(refreshToken);
    await user.save();

    setAuthCookies(res, accessToken, refreshToken);

    res.status(200).json({
      success: true,
      message: 'Signed in with Google.',
      user: sanitizeUser(user),
      accessToken,
      refreshToken,
    });
  } catch (error) {
    next(error);
  }
}

export async function refresh(req: Request, res: Response): Promise<void> {
  try {
    const bodyToken =
      typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
    const incomingToken = (req.cookies?.[REFRESH_COOKIE] as string | undefined) || bodyToken;
    if (!incomingToken) {
      res.status(401).json({ success: false, message: 'Refresh token missing.' });
      return;
    }

    const decoded = verifyRefreshToken(incomingToken);
    const user = await User.findById(decoded.userId).select('+refreshTokenHash');

    if (
      !user ||
      !user.refreshTokenHash ||
      user.refreshTokenHash !== hashOpaqueToken(incomingToken)
    ) {
      clearAuthCookies(res);
      res.status(401).json({ success: false, message: 'Invalid refresh session.' });
      return;
    }

    if (user.status !== 'active') {
      clearAuthCookies(res);
      res.status(403).json({ success: false, message: 'Account is not active.' });
      return;
    }

    const payload = { userId: String(user._id), role: user.role, email: user.email };
    const newAccessToken = signAccessToken(payload);
    const newRefreshToken = signRefreshToken(payload);

    user.refreshTokenHash = hashOpaqueToken(newRefreshToken);
    await user.save();

    setAuthCookies(res, newAccessToken, newRefreshToken);

    res.status(200).json({
      success: true,
      user: sanitizeUser(user),
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    });
  } catch {
    clearAuthCookies(res);
    res.status(401).json({ success: false, message: 'Expired refresh token.' });
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const bodyToken =
      typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined;
    const incomingToken = (req.cookies?.[REFRESH_COOKIE] as string | undefined) || bodyToken;
    if (incomingToken) {
      try {
        const decoded = verifyRefreshToken(incomingToken);
        await User.findByIdAndUpdate(decoded.userId, { refreshTokenHash: null });
      } catch {
        // Ignore expired token during logout
      }
    }
    clearAuthCookies(res);
    res.status(200).json({ success: true, message: 'Signed out successfully.' });
  } catch (error) {
    next(error);
  }
}

export async function getMe(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Not authenticated.' });
    return;
  }
  res.status(200).json({
    success: true,
    user: sanitizeUser(req.user),
  });
}

export async function forgotPassword(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = forgotPasswordSchema.parse(req.body);
    const user = await User.findOne({ email: parsed.email }).select(
      '+resetPasswordTokenHash +resetPasswordExpiresAt',
    );

    // Always return generic success to avoid email enumeration
    if (!user || user.provider === 'google') {
      res.status(200).json({
        success: true,
        message: 'If an account matches that email, a password reset link has been prepared.',
      });
      return;
    }

    const rawToken = generateRandomToken();
    user.resetPasswordTokenHash = hashOpaqueToken(rawToken);
    user.resetPasswordExpiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await user.save();

    const resetUrl = `${env.clientUrl}/reset-password?token=${rawToken}`;
    const emailResult = await sendPasswordResetEmail({
      to: user.email,
      name: user.name,
      resetUrl,
    });

    if (!env.isProd) {
      console.log(
        `[DEV] Password reset URL for ${user.email} (emailSent=${emailResult.sent}): ${resetUrl}`,
      );
    }

    res.status(200).json({
      success: true,
      message: 'If an account matches that email, a password reset link has been prepared.',
      ...(env.isProd ? {} : { devResetToken: rawToken }),
    });
  } catch (error) {
    next(error);
  }
}

export async function resetPassword(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = resetPasswordSchema.parse(req.body);
    const tokenHash = hashOpaqueToken(parsed.token);

    const user = await User.findOne({
      resetPasswordTokenHash: tokenHash,
      resetPasswordExpiresAt: { $gt: new Date() },
    }).select('+passwordHash +resetPasswordTokenHash +resetPasswordExpiresAt +refreshTokenHash');

    if (!user) {
      res.status(400).json({
        success: false,
        message: 'Reset link is invalid or has expired.',
      });
      return;
    }

    user.passwordHash = await hashPassword(parsed.password);
    user.resetPasswordTokenHash = null;
    user.resetPasswordExpiresAt = null;
    user.refreshTokenHash = null; // Force re-login on all devices
    await user.save();

    clearAuthCookies(res);

    res.status(200).json({
      success: true,
      message: 'Password reset successfully. Please sign in with your new password.',
    });
  } catch (error) {
    next(error);
  }
}
