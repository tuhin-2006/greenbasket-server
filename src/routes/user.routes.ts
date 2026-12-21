import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Address } from '../models/Address.js';
import { User } from '../models/User.js';
import { sanitizeUser } from '../utils/auth.js';

const router = Router();

const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  avatarUrl: z
    .string()
    .trim()
    .refine((v) => !v || /^https?:\/\/.+/i.test(v), 'Invalid URL')
    .optional(),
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

// Saved delivery addresses
router.get('/addresses', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const addresses = await Address.find({ user: req.user!._id }).sort({ isDefault: -1, createdAt: -1 });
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
