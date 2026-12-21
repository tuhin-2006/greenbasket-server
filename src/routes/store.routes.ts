import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { toSlug } from '../utils/slug.js';

const router = Router();

const storeSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(500).optional(),
  address: z.string().trim().min(5).max(250),
  contact: z.string().trim().max(40).optional(),
  logo: z.string().trim().optional(),
});

// Public store listing with product count aggregation
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const stores = await Store.aggregate([
      { $match: { status: 'active' } },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from: 'products',
          localField: '_id',
          foreignField: 'store',
          as: 'storeProducts',
        },
      },
      {
        $project: {
          name: 1,
          slug: 1,
          description: 1,
          address: 1,
          contact: 1,
          logo: 1,
          image: '$logo',
          status: 1,
          productCount: { $size: '$storeProducts' },
        },
      },
    ]);

    res.json({ success: true, data: stores });
  } catch (error) {
    next(error);
  }
});

// Manager creates/updates their own store (server sets manager from req.user._id)
router.post(
  '/',
  authenticate,
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = storeSchema.parse(req.body);
      const existing = await Store.findOne({ manager: req.user!._id });
      if (existing) {
        res.status(409).json({ success: false, message: 'You already have an assigned store.' });
        return;
      }
      const slug = `${toSlug(parsed.name)}-${Date.now().toString(36)}`;
      const store = await Store.create({
        ...parsed,
        slug,
        manager: req.user!._id,
        status: 'active',
      });
      res.status(201).json({ success: true, data: store });
    } catch (error) {
      next(error);
    }
  },
);

router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const store = await Store.findById(req.params.id).populate('manager', 'name email');
    if (!store) {
      res.status(404).json({ success: false, message: 'Store not found.' });
      return;
    }
    const products = await Product.find({ store: store._id, isAvailable: true }).sort({
      createdAt: -1,
    });
    res.json({ success: true, data: { store, products } });
  } catch (error) {
    next(error);
  }
});

export default router;
