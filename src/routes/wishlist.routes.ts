import { Router, type NextFunction, type Response } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Product } from '../models/Product.js';
import { Wishlist } from '../models/Wishlist.js';

const router = Router();
router.use(authenticate);

function serializeWishlistProduct(p: InstanceType<typeof Product>) {
  return {
    _id: String(p._id),
    name: p.name,
    description: p.description,
    category: p.categoryName,
    storeId: String(p.store),
    storeName: p.storeName,
    unit: p.unit,
    price: p.price,
    discountPrice: p.discountPrice ?? null,
    stock: p.stock,
    image: p.images[0] || '',
    images: p.images,
    isAvailable: p.isAvailable && p.stock > 0,
    isFeatured: p.isFeatured,
    averageRating: p.averageRating || 0,
    reviewCount: p.reviewCount || 0,
  };
}

// Get current user's wishlist products
router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const wishlist = await Wishlist.findOne({ user: req.user!._id }).populate('products');
    const docs = (wishlist?.products || []) as unknown as Array<InstanceType<typeof Product>>;
    const products = docs.filter((p) => p && p._id).map(serializeWishlistProduct);

    res.json({
      success: true,
      data: products,
      productIds: products.map((p) => p._id),
    });
  } catch (error) {
    next(error);
  }
});

// Toggle product in wishlist
router.post('/toggle', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = z.object({ productId: z.string().min(1) }).parse(req.body);
    if (!mongoose.Types.ObjectId.isValid(parsed.productId)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const product = await Product.findById(parsed.productId);
    if (!product) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }

    let wishlist = await Wishlist.findOne({ user: req.user!._id });
    if (!wishlist) {
      wishlist = await Wishlist.create({ user: req.user!._id, products: [product._id] });
      res.status(201).json({
        success: true,
        saved: true,
        message: 'Added to wishlist.',
        productIds: [String(product._id)],
      });
      return;
    }

    const existingIdx = wishlist.products.findIndex((id) => String(id) === String(product._id));
    let saved = false;
    if (existingIdx >= 0) {
      wishlist.products.splice(existingIdx, 1);
    } else {
      wishlist.products.push(product._id);
      saved = true;
    }

    await wishlist.save();
    res.json({
      success: true,
      saved,
      message: saved ? 'Added to wishlist.' : 'Removed from wishlist.',
      productIds: wishlist.products.map((id) => String(id)),
    });
  } catch (error) {
    next(error);
  }
});

// Remove product from wishlist
router.delete('/:productId', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { productId } = req.params;
    const wishlist = await Wishlist.findOne({ user: req.user!._id });
    if (wishlist) {
      wishlist.products = wishlist.products.filter((id) => String(id) !== productId);
      await wishlist.save();
    }
    res.json({
      success: true,
      message: 'Removed from wishlist.',
      productIds: wishlist ? wishlist.products.map((id) => String(id)) : [],
    });
  } catch (error) {
    next(error);
  }
});

export default router;
