import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Coupon, type ICoupon } from '../models/Coupon.js';

const router = Router();

export function calculateCouponDiscount(coupon: ICoupon, orderSubtotal: number): number {
  let discount = 0;
  if (coupon.discountType === 'percentage') {
    discount = (orderSubtotal * coupon.discountValue) / 100;
    if (coupon.maxDiscountAmount && coupon.maxDiscountAmount > 0) {
      discount = Math.min(discount, coupon.maxDiscountAmount);
    }
  } else {
    discount = coupon.discountValue;
  }
  return Number(Math.min(Math.max(discount, 0), orderSubtotal).toFixed(2));
}

export async function validateCouponForSubtotal(rawCode: string, orderSubtotal: number) {
  const code = rawCode.trim().toUpperCase();
  if (!code) {
    return { valid: false as const, message: 'Please enter a coupon code.' };
  }

  const coupon = await Coupon.findOne({ code });
  if (!coupon) {
    return { valid: false as const, message: 'Coupon code not found.' };
  }
  if (!coupon.isActive) {
    return { valid: false as const, message: 'This coupon is currently inactive.' };
  }
  if (coupon.expiresAt.getTime() <= Date.now()) {
    return { valid: false as const, message: 'This coupon has expired.' };
  }
  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
    return { valid: false as const, message: 'This coupon has reached its usage limit.' };
  }
  if (orderSubtotal < coupon.minOrderAmount) {
    return {
      valid: false as const,
      message: `Minimum order amount of $${coupon.minOrderAmount.toFixed(2)} is required for ${coupon.code}.`,
    };
  }

  const discountAmount = calculateCouponDiscount(coupon, orderSubtotal);
  return {
    valid: true as const,
    coupon,
    discountAmount,
  };
}

const couponSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, 'Coupon code must be at least 3 characters.')
    .max(30)
    .transform((v) => v.toUpperCase()),
  description: z.string().trim().max(240).optional(),
  discountType: z.enum(['percentage', 'fixed']),
  discountValue: z.coerce.number().positive('Discount value must be greater than 0.'),
  minOrderAmount: z.coerce.number().min(0).default(0),
  maxDiscountAmount: z.coerce.number().min(0).nullable().optional(),
  expiresAt: z.string().min(1, 'Expiration date is required.'),
  usageLimit: z.coerce.number().int().min(1).nullable().optional(),
  isActive: z.boolean().optional(),
});

// Authenticated customer validates a coupon during checkout
router.post(
  '/validate',
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = z
        .object({
          code: z.string().trim().min(1),
          subtotal: z.coerce.number().min(0),
        })
        .parse(req.body);

      const check = await validateCouponForSubtotal(parsed.code, parsed.subtotal);
      if (!check.valid) {
        res.status(400).json({ success: false, message: check.message });
        return;
      }

      res.json({
        success: true,
        message: `Coupon ${check.coupon.code} applied!`,
        data: {
          code: check.coupon.code,
          description: check.coupon.description,
          discountType: check.coupon.discountType,
          discountValue: check.coupon.discountValue,
          discountAmount: check.discountAmount,
          minOrderAmount: check.coupon.minOrderAmount,
          maxDiscountAmount: check.coupon.maxDiscountAmount,
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

// Admin-only Coupon Management
router.get(
  '/',
  authenticate,
  authorizeRoles('admin'),
  async (_req, res: Response, next: NextFunction) => {
    try {
      const coupons = await Coupon.find().sort({ createdAt: -1 });
      res.json({ success: true, data: coupons });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  '/',
  authenticate,
  authorizeRoles('admin'),
  async (req, res: Response, next: NextFunction) => {
    try {
      const parsed = couponSchema.parse(req.body);
      if (parsed.discountType === 'percentage' && parsed.discountValue > 90) {
        res.status(400).json({
          success: false,
          message: 'Percentage discount cannot exceed 90%.',
        });
        return;
      }

      const existing = await Coupon.findOne({ code: parsed.code });
      if (existing) {
        res.status(409).json({
          success: false,
          message: `Coupon code "${parsed.code}" already exists.`,
        });
        return;
      }

      const expiresDate = new Date(parsed.expiresAt);
      if (Number.isNaN(expiresDate.getTime())) {
        res.status(400).json({ success: false, message: 'Invalid expiration date.' });
        return;
      }

      const coupon = await Coupon.create({
        code: parsed.code,
        description: parsed.description || '',
        discountType: parsed.discountType,
        discountValue: parsed.discountValue,
        minOrderAmount: parsed.minOrderAmount,
        maxDiscountAmount: parsed.maxDiscountAmount || null,
        expiresAt: expiresDate,
        usageLimit: parsed.usageLimit || null,
        isActive: parsed.isActive ?? true,
      });

      res.status(201).json({ success: true, message: 'Coupon created.', data: coupon });
    } catch (error) {
      next(error);
    }
  },
);

router.patch(
  '/:id',
  authenticate,
  authorizeRoles('admin'),
  async (req, res: Response, next: NextFunction) => {
    try {
      const parsed = z
        .object({
          code: z
            .string()
            .trim()
            .min(3, 'Coupon code must be at least 3 characters.')
            .max(30)
            .transform((v) => v.toUpperCase())
            .optional(),
          description: z.string().trim().max(240).optional(),
          discountType: z.enum(['percentage', 'fixed']).optional(),
          discountValue: z.coerce
            .number()
            .positive('Discount value must be greater than 0.')
            .optional(),
          minOrderAmount: z.coerce.number().min(0).optional(),
          maxDiscountAmount: z.coerce.number().min(0).nullable().optional(),
          isActive: z.boolean().optional(),
          usageLimit: z.coerce.number().int().min(1).nullable().optional(),
          expiresAt: z.string().min(1).optional(),
        })
        .parse(req.body);

      const existing = await Coupon.findById(req.params.id);
      if (!existing) {
        res.status(404).json({ success: false, message: 'Coupon not found.' });
        return;
      }

      const nextDiscountType = parsed.discountType ?? existing.discountType;
      const nextDiscountValue = parsed.discountValue ?? existing.discountValue;
      if (nextDiscountType === 'percentage' && nextDiscountValue > 90) {
        res.status(400).json({
          success: false,
          message: 'Percentage discount cannot exceed 90%.',
        });
        return;
      }

      if (parsed.code !== undefined && parsed.code !== existing.code) {
        const duplicate = await Coupon.findOne({ code: parsed.code, _id: { $ne: existing._id } });
        if (duplicate) {
          res.status(409).json({
            success: false,
            message: `Coupon code "${parsed.code}" already exists.`,
          });
          return;
        }
      }

      const update: Record<string, unknown> = {};
      if (parsed.code !== undefined) update.code = parsed.code;
      if (parsed.description !== undefined) update.description = parsed.description;
      if (parsed.discountType !== undefined) update.discountType = parsed.discountType;
      if (parsed.discountValue !== undefined) update.discountValue = parsed.discountValue;
      if (parsed.minOrderAmount !== undefined) update.minOrderAmount = parsed.minOrderAmount;
      if (parsed.maxDiscountAmount !== undefined) {
        update.maxDiscountAmount = parsed.maxDiscountAmount || null;
      }
      if (parsed.isActive !== undefined) update.isActive = parsed.isActive;
      if (parsed.usageLimit !== undefined) update.usageLimit = parsed.usageLimit;
      if (parsed.expiresAt) {
        const expiresDate = new Date(parsed.expiresAt);
        if (Number.isNaN(expiresDate.getTime())) {
          res.status(400).json({ success: false, message: 'Invalid expiration date.' });
          return;
        }
        update.expiresAt = expiresDate;
      }

      const coupon = await Coupon.findByIdAndUpdate(req.params.id, update, {
        new: true,
        runValidators: true,
      });
      res.json({ success: true, message: 'Coupon updated.', data: coupon });
    } catch (error) {
      next(error);
    }
  },
);

router.delete(
  '/:id',
  authenticate,
  authorizeRoles('admin'),
  async (req, res: Response, next: NextFunction) => {
    try {
      const deleted = await Coupon.findByIdAndDelete(req.params.id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Coupon not found.' });
        return;
      }
      res.json({ success: true, message: 'Coupon deleted.' });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
