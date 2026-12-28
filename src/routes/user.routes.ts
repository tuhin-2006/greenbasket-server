import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Address } from '../models/Address.js';
import { User } from '../models/User.js';
import { sanitizeUser, verifyPassword, hashPassword } from '../utils/auth.js';

const router = Router();

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().max(30).optional(),
  avatarUrl: z
    .string()
    .trim()
    .refine((v) => !v || /^https?:\/\/.+/i.test(v), 'Invalid URL')
    .optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.'),
  newPassword: z
    .string()
    .min(6, 'Must be at least 6 characters.')
    .regex(/[A-Z]/, 'Must include an uppercase letter.')
    .regex(/[a-z]/, 'Must include a lowercase letter.'),
});

const addressSchema = z.object({
  fullName: z.string().trim().min(2).max(80),
  phone: z.string().trim().min(6).max(25),
  streetAddress: z.string().trim().min(5).max(300),
  city: z.string().trim().min(2).max(60).default('Dhaka'),
  notes: z.string().trim().max(300).optional(),
  isDefault: z.boolean().optional(),
});

router.use(authenticate);

// Update own profile (never allows changing role or status)
router.patch('/profile', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = updateProfileSchema.parse(req.body);
    const updates: Record<string, string> = {};
    if (parsed.name !== undefined) updates.name = parsed.name;
    if (parsed.phone !== undefined) updates.phone = parsed.phone;
    if (parsed.avatarUrl !== undefined) updates.avatarUrl = parsed.avatarUrl;

    const user = await User.findByIdAndUpdate(req.user!._id, updates, { new: true });
    if (!user) {
      res.status(404).json({ success: false, message: 'User not found.' });
      return;
    }
    res.json({ success: true, user: sanitizeUser(user) });
  } catch (error) {
    next(error);
  }
});

// Change password
router.patch('/change-password', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = changePasswordSchema.parse(req.body);
    const user = await User.findById(req.user!._id).select('+passwordHash');
    if (!user || !user.passwordHash) {
      res.status(400).json({
        success: false,
        message: 'Password change is not available for Google-only accounts.',
      });
      return;
    }

    const matches = await verifyPassword(parsed.currentPassword, user.passwordHash);
    if (!matches) {
      res.status(400).json({ success: false, message: 'Current password is incorrect.' });
      return;
    }

    user.passwordHash = await hashPassword(parsed.newPassword);
    user.refreshTokenHash = null;
    await user.save();
    res.json({ success: true, message: 'Password updated successfully.' });
  } catch (error) {
    next(error);
  }
});

// Saved delivery addresses
router.get('/addresses', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const addresses = await Address.find({ user: req.user!._id }).sort({
      isDefault: -1,
      createdAt: -1,
    });
    res.json({ success: true, data: addresses });
  } catch (error) {
    next(error);
  }
});

router.post('/addresses', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = addressSchema.parse(req.body);
    if (parsed.isDefault) {
      await Address.updateMany({ user: req.user!._id }, { isDefault: false });
    }
    const address = await Address.create({ ...parsed, user: req.user!._id });
    res.status(201).json({ success: true, data: address });
  } catch (error) {
    next(error);
  }
});

router.delete('/addresses/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await Address.findOneAndDelete({ _id: req.params.id, user: req.user!._id });
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Address not found.' });
      return;
    }
    res.json({ success: true, message: 'Address removed.' });
  } catch (error) {
    next(error);
  }
});

export default router;
