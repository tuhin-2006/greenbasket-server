import { Router, type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Product } from '../models/Product.js';
import { Review } from '../models/Review.js';

const router = Router();

async function recomputeProductRating(productId: mongoose.Types.ObjectId) {
  const stats = await Review.aggregate([
    { $match: { product: productId } },
    {
      $group: {
        _id: '$product',
        averageRating: { $avg: '$rating' },
        reviewCount: { $sum: 1 },
      },
    },
  ]);

  const result = stats[0] || { averageRating: 0, reviewCount: 0 };
  await Product.findByIdAndUpdate(productId, {
    averageRating: Number((result.averageRating || 0).toFixed(1)),
    reviewCount: result.reviewCount || 0,
  });
  return {
    averageRating: Number((result.averageRating || 0).toFixed(1)),
    reviewCount: result.reviewCount || 0,
  };
}

// Public: list reviews for a product
router.get('/product/:productId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const productId = Array.isArray(req.params.productId)
      ? req.params.productId[0]
      : req.params.productId;
    if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const reviews = await Review.find({ product: productId }).sort({ createdAt: -1 });
    const product = await Product.findById(productId).select('averageRating reviewCount');

    res.json({
      success: true,
      data: reviews,
      averageRating: product?.averageRating || 0,
      reviewCount: product?.reviewCount || reviews.length,
    });
  } catch (error) {
    next(error);
  }
});

// Check if current logged-in customer has purchased this product
router.get(
  '/eligibility/:productId',
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const productId = Array.isArray(req.params.productId)
        ? req.params.productId[0]
        : req.params.productId;
      if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
        res.json({ success: true, canReview: false });
        return;
      }

      const purchase = await Order.exists({
        customer: req.user!._id,
        'items.product': new mongoose.Types.ObjectId(productId),
        orderStatus: { $ne: 'cancelled' },
      });

      res.json({ success: true, canReview: Boolean(purchase) });
    } catch (error) {
      next(error);
    }
  },
);

// Create or update a review — strictly restricted to customers who purchased the product
router.post('/', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = z
      .object({
        productId: z.string().min(1),
        rating: z.coerce.number().int().min(1).max(5),
        comment: z.string().trim().min(3, 'Please write at least 3 characters.').max(1000),
      })
      .parse(req.body);

    if (!mongoose.Types.ObjectId.isValid(parsed.productId)) {
      res.status(400).json({ success: false, message: 'Invalid product ID.' });
      return;
    }

    const productObjectId = new mongoose.Types.ObjectId(parsed.productId);
    const product = await Product.findById(productObjectId);
    if (!product) {
      res.status(404).json({ success: false, message: 'Product not found.' });
      return;
    }

    // Strict verified-purchase check
    const hasPurchased = await Order.exists({
      customer: req.user!._id,
      'items.product': productObjectId,
      orderStatus: { $ne: 'cancelled' },
    });

    if (!hasPurchased) {
      res.status(403).json({
        success: false,
        message: 'Only customers who have purchased this product can leave a review.',
      });
      return;
    }

    const review = await Review.findOneAndUpdate(
      { product: productObjectId, user: req.user!._id },
      {
        $set: {
          userName: req.user!.name,
          userAvatar: req.user!.avatarUrl || '',
          rating: parsed.rating,
          comment: parsed.comment,
        },
      },
      { upsert: true, new: true, runValidators: true },
    );

    const summary = await recomputeProductRating(productObjectId);
    res.status(201).json({
      success: true,
      message: 'Review saved! Thank you for your feedback.',
      data: review,
      ...summary,
    });
  } catch (error) {
    next(error);
  }
});

// Delete a review (owner or admin)
router.delete('/:id', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const review = await Review.findById(req.params.id);
    if (!review) {
      res.status(404).json({ success: false, message: 'Review not found.' });
      return;
    }

    if (String(review.user) !== String(req.user!._id) && req.user!.role !== 'admin') {
      res.status(403).json({ success: false, message: 'Not authorized to delete this review.' });
      return;
    }

    const productId = review.product;
    await review.deleteOne();
    const summary = await recomputeProductRating(productId);
    res.json({ success: true, message: 'Review deleted.', ...summary });
  } catch (error) {
    next(error);
  }
});

export default router;
