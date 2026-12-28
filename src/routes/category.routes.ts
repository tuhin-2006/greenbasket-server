import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';
import { Category } from '../models/Category.js';
import { toSlug } from '../utils/slug.js';

const router = Router();

const categorySchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(250).optional(),
  image: z.string().trim().optional(),
  isActive: z.boolean().optional(),
});

// Public list (active only)
router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const categories = await Category.find({ isActive: true }).sort({ name: 1 });
    res.json({ success: true, data: categories });
  } catch (error) {
    next(error);
  }
});

// Admin list (includes inactive categories)
router.get(
  '/all',
  authenticate,
  authorizeRoles('admin'),
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const categories = await Category.find().sort({ name: 1 });
      res.json({ success: true, data: categories });
    } catch (error) {
      next(error);
    }
  },
);

// Admin CRUD
router.post(
  '/',
  authenticate,
  authorizeRoles('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = categorySchema.parse(req.body);
      const slug = toSlug(parsed.name);
      const exists = await Category.findOne({ $or: [{ name: parsed.name }, { slug }] });
      if (exists) {
        res.status(409).json({ success: false, message: 'Category already exists.' });
        return;
      }
      const category = await Category.create({ ...parsed, slug });
      res.status(201).json({ success: true, data: category });
    } catch (error) {
      next(error);
    }
  },
);

router.patch(
  '/:id',
  authenticate,
  authorizeRoles('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = categorySchema.partial().parse(req.body);
      const updates: Record<string, unknown> = { ...parsed };
      if (parsed.name) updates.slug = toSlug(parsed.name);
      const updated = await Category.findByIdAndUpdate(req.params.id, updates, { new: true });
      if (!updated) {
        res.status(404).json({ success: false, message: 'Category not found.' });
        return;
      }
      res.json({ success: true, data: updated });
    } catch (error) {
      next(error);
    }
  },
);

router.delete(
  '/:id',
  authenticate,
  authorizeRoles('admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const deleted = await Category.findByIdAndDelete(req.params.id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Category not found.' });
        return;
      }
      res.json({ success: true, message: 'Category deleted.' });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
