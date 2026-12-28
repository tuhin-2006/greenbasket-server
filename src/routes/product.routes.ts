import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Category } from '../models/Category.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { toSlug } from '../utils/slug.js';

const router = Router();

const productSchema = z.object({
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().min(5).max(2000),
  images: z.array(z.string().trim()).min(1, 'At least one product image is required.'),
  category: z.string().trim().min(1, 'Category is required.'),
  price: z.coerce.number().positive('Price must be greater than 0.'),
  discountPrice: z.coerce.number().min(0).nullable().optional(),
  unit: z.string().trim().min(1).max(40),
  stock: z.coerce.number().int().min(0),
  isFeatured: z.boolean().optional(),
});

function serializeProduct(p: InstanceType<typeof Product>) {
  return {
    _id: String(p._id),
    name: p.name,
    slug: p.slug,
    description: p.description,
    image: p.images[0] || '',
    images: p.images,
    category: p.categoryName,
    categoryId: String(p.category),
    storeId: String(p.store),
    storeName: p.storeName,
    price: p.price,
    discountPrice: p.discountPrice ?? null,
    unit: p.unit,
    stock: p.stock,
    isAvailable: p.isAvailable && p.stock > 0,
    isFeatured: p.isFeatured,
    averageRating: p.averageRating || 0,
    reviewCount: p.reviewCount || 0,
    createdAt: p.createdAt,
  };
}

// Public advanced search, filtering, sorting, and server-side pagination
router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 12));
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = {};

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { description: regex }, { categoryName: regex }];
    }

    if (typeof req.query.category === 'string' && req.query.category.trim()) {
      filter.categoryName = req.query.category.trim();
    }

    if (typeof req.query.store === 'string' && req.query.store.trim()) {
      filter.storeName = req.query.store.trim();
    }

    if (req.query.featured === 'true') {
      filter.isFeatured = true;
    }

    if (req.query.inStock === 'true') {
      filter.stock = { $gt: 0 };
      filter.isAvailable = true;
    }

    if (req.query.hasDiscount === 'true') {
      filter.discountPrice = { $ne: null, $gt: 0 };
    }

    const minPrice = Number(req.query.minPrice);
    const maxPrice = Number(req.query.maxPrice);
    if (!Number.isNaN(minPrice) || !Number.isNaN(maxPrice)) {
      const range: Record<string, number> = {};
      if (req.query.minPrice && !Number.isNaN(minPrice)) range.$gte = minPrice;
      if (req.query.maxPrice && !Number.isNaN(maxPrice)) range.$lte = maxPrice;
      if (Object.keys(range).length > 0) filter.price = range;
    }

    let sortOption: Record<string, 1 | -1> = { createdAt: -1 };
    if (req.query.sort === 'price_asc') sortOption = { price: 1 };
    else if (req.query.sort === 'price_desc') sortOption = { price: -1 };
    else if (req.query.sort === 'newest') sortOption = { createdAt: -1 };

    const [items, total] = await Promise.all([
      Product.find(filter).sort(sortOption).skip(skip).limit(limit),
      Product.countDocuments(filter),
    ]);

    res.json({
      success: true,
      products: items.map(serializeProduct),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error) {
    next(error);
  }
});

// Public single product details (client gates /products/:id for UX; API exposes catalog item)
router.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const product = await Product.findById(req.params.id).populate('store', 'name address contact');
    if (!product) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }
    const storeDoc = product.store as unknown as { address?: string };
    res.json({
      success: true,
      data: {
        ...serializeProduct(product),
        storeAddress: storeDoc?.address || '',
      },
    });
  } catch (error) {
    next(error);
  }
});

// Manager creates product scoped strictly to THEIR assigned store (never trusts client storeId)
router.post(
  '/',
  authenticate,
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = productSchema.parse(req.body);

      const store = await Store.findOne({ manager: req.user!._id });
      if (!store && req.user!.role === 'manager') {
        res.status(400).json({
          success: false,
          message: 'No store is assigned to your manager account yet.',
        });
        return;
      }

      const targetStore = store || (await Store.findOne({ status: 'active' }));
      if (!targetStore) {
        res.status(400).json({ success: false, message: 'No active store available.' });
        return;
      }

      let categoryDoc = await Category.findOne({
        $or: [{ name: parsed.category }, { slug: toSlug(parsed.category) }],
      });
      if (!categoryDoc) {
        categoryDoc = await Category.create({
          name: parsed.category,
          slug: toSlug(parsed.category),
        });
      }

      const slug = `${toSlug(parsed.name)}-${Date.now().toString(36)}`;
      const product = await Product.create({
        name: parsed.name,
        slug,
        description: parsed.description,
        images: parsed.images,
        category: categoryDoc._id,
        categoryName: categoryDoc.name,
        store: targetStore._id,
        storeName: targetStore.name,
        price: parsed.price,
        discountPrice:
          parsed.discountPrice && parsed.discountPrice < parsed.price ? parsed.discountPrice : null,
        unit: parsed.unit,
        stock: parsed.stock,
        isAvailable: parsed.stock > 0,
        isFeatured: Boolean(parsed.isFeatured),
      });

      res.status(201).json({ success: true, data: serializeProduct(product) });
    } catch (error) {
      next(error);
    }
  },
);

// Update product with strict ownership check for Store Managers
router.patch(
  '/:id',
  authenticate,
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const product = await Product.findById(req.params.id);
      if (!product) {
        res.status(404).json({ success: false, message: 'Product not found.' });
        return;
      }

      if (req.user!.role === 'manager') {
        const store = await Store.findOne({ manager: req.user!._id });
        if (!store || String(product.store) !== String(store._id)) {
          res.status(403).json({
            success: false,
            message: 'You can only update products belonging to your assigned store.',
          });
          return;
        }
      }

      const parsed = productSchema.partial().parse(req.body);
      if (parsed.name) product.name = parsed.name;
      if (parsed.description) product.description = parsed.description;
      if (parsed.images) product.images = parsed.images;
      if (parsed.price !== undefined) product.price = parsed.price;
      if (parsed.discountPrice !== undefined) {
        product.discountPrice =
          parsed.discountPrice && parsed.discountPrice < product.price
            ? parsed.discountPrice
            : null;
      }
      if (parsed.unit) product.unit = parsed.unit;
      if (parsed.category) {
        let categoryDoc = await Category.findOne({
          $or: [{ name: parsed.category }, { slug: toSlug(parsed.category) }],
        });
        if (!categoryDoc) {
          categoryDoc = await Category.create({
            name: parsed.category,
            slug: toSlug(parsed.category),
          });
        }
        product.category = categoryDoc._id;
        product.categoryName = categoryDoc.name;
      }
      if (parsed.stock !== undefined) {
        product.stock = parsed.stock;
        product.isAvailable = parsed.stock > 0;
      }
      if (parsed.isFeatured !== undefined) product.isFeatured = parsed.isFeatured;

      await product.save();
      res.json({ success: true, data: serializeProduct(product) });
    } catch (error) {
      next(error);
    }
  },
);

// Delete product with strict ownership check for Store Managers
router.delete(
  '/:id',
  authenticate,
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const product = await Product.findById(req.params.id);
      if (!product) {
        res.status(404).json({ success: false, message: 'Product not found.' });
        return;
      }

      if (req.user!.role === 'manager') {
        const store = await Store.findOne({ manager: req.user!._id });
        if (!store || String(product.store) !== String(store._id)) {
          res.status(403).json({
            success: false,
            message: 'You can only delete products belonging to your assigned store.',
          });
          return;
        }
      }

      await product.deleteOne();
      res.json({ success: true, message: 'Product deleted.' });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
