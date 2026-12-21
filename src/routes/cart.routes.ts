import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Cart } from '../models/Cart.js';
import { Product } from '../models/Product.js';

const router = Router();
router.use(authenticate);

const addToCartSchema = z.object({
  productId: z.string().min(1),
  quantity: z.coerce.number().int().min(1).default(1),
});

const updateCartSchema = z.object({
  quantity: z.coerce.number().int().min(0),
});

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const cart = await Cart.findOne({ user: req.user!._id }).populate('items.product');
    if (!cart) {
      res.json({ success: true, data: { items: [], subtotal: 0, totalQuantity: 0 } });
      return;
    }

    const items = cart.items
      .filter((i) => i.product)
      .map((i) => {
        const p = i.product as unknown as {
          _id: string;
          name: string;
          storeName: string;
          unit: string;
          price: number;
          discountPrice?: number | null;
          images: string[];
          stock: number;
        };
        const effectivePrice =
          p.discountPrice && p.discountPrice < p.price ? p.discountPrice : p.price;
        return {
          productId: String(p._id),
          name: p.name,
          storeName: p.storeName,
          unit: p.unit,
          price: effectivePrice,
          originalPrice: p.price,
          image: p.images?.[0] || '',
          stock: p.stock,
          quantity: i.quantity,
          lineTotal: Number((effectivePrice * i.quantity).toFixed(2)),
        };
      });

    const subtotal = Number(items.reduce((sum, i) => sum + i.lineTotal, 0).toFixed(2));
    const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);

    res.json({ success: true, data: { items, subtotal, totalQuantity } });
  } catch (error) {
    next(error);
  }
});

router.post('/items', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = addToCartSchema.parse(req.body);
    const product = await Product.findById(parsed.productId);
    if (!product || !product.isAvailable || product.stock <= 0) {
      res.status(400).json({ success: false, message: 'Product is currently out of stock.' });
      return;
    }

    let cart = await Cart.findOne({ user: req.user!._id });
    if (!cart) cart = new Cart({ user: req.user!._id, items: [] });

    const existing = cart.items.find((i) => String(i.product) === parsed.productId);
    const nextQty = (existing?.quantity || 0) + parsed.quantity;
    if (nextQty > product.stock) {
      res.status(400).json({
        success: false,
        message: `Only ${product.stock} unit(s) available in stock.`,
      });
      return;
    }

    if (existing) existing.quantity = nextQty;
    else cart.items.push({ product: product._id, quantity: parsed.quantity });

    await cart.save();
    res.status(200).json({ success: true, message: 'Added to cart.' });
  } catch (error) {
    next(error);
  }
});

router.patch('/items/:productId', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = updateCartSchema.parse(req.body);
    const cart = await Cart.findOne({ user: req.user!._id });
    if (!cart) {
      res.status(404).json({ success: false, message: 'Cart not found.' });
      return;
    }

    if (parsed.quantity === 0) {
      cart.items = cart.items.filter((i) => String(i.product) !== req.params.productId);
    } else {
      const product = await Product.findById(req.params.productId);
      if (!product || parsed.quantity > product.stock) {
        res.status(400).json({
          success: false,
          message: `Only ${product?.stock ?? 0} unit(s) available in stock.`,
        });
        return;
      }
      const existing = cart.items.find((i) => String(i.product) === req.params.productId);
      if (!existing) {
        res.status(404).json({ success: false, message: 'Item not found in cart.' });
        return;
      }
      existing.quantity = parsed.quantity;
    }

    await cart.save();
    res.json({ success: true, message: 'Cart updated.' });
  } catch (error) {
    next(error);
  }
});

router.delete('/items/:productId', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await Cart.findOneAndUpdate(
      { user: req.user!._id },
      { $pull: { items: { product: req.params.productId } } },
    );
    res.json({ success: true, message: 'Item removed from cart.' });
  } catch (error) {
    next(error);
  }
});

router.delete('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await Cart.findOneAndUpdate({ user: req.user!._id }, { $set: { items: [] } });
    res.json({ success: true, message: 'Cart cleared.' });
  } catch (error) {
    next(error);
  }
});

export default router;
