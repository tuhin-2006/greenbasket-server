import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Cart } from '../models/Cart.js';
import { Order } from '../models/Order.js';
import { Payment } from '../models/Payment.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';

const router = Router();
router.use(authenticate);

const DELIVERY_FEE = 2.5;
const FREE_DELIVERY_THRESHOLD = 40;

const createOrderSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.coerce.number().int().min(1),
      }),
    )
    .min(1, 'At least one item is required.'),
  deliveryAddress: z.object({
    fullName: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(6).max(25),
    streetAddress: z.string().trim().min(5).max(300),
    city: z.string().trim().min(2).max(60).default('Dhaka'),
    notes: z.string().trim().max(300).optional(),
  }),
  paymentMethod: z.enum(['cod', 'stripe']),
});

const statusUpdateSchema = z.object({
  orderStatus: z.enum([
    'pending',
    'confirmed',
    'processing',
    'ready_for_delivery',
    'out_for_delivery',
    'delivered',
    'cancelled',
  ]),
});

// Create order — server strictly computes ALL prices, discounts, delivery fee, and totals from MongoDB
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = createOrderSchema.parse(req.body);
    const productIds = parsed.items.map((i) => i.productId);
    const products = await Product.find({ _id: { $in: productIds } });
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    let subtotal = 0;
    let totalDiscount = 0;
    const orderItems = [];

    for (const reqItem of parsed.items) {
      const product = productMap.get(reqItem.productId);
      if (!product) {
        res.status(404).json({ success: false, message: 'One or more products no longer exist.' });
        return;
      }
      if (product.stock < reqItem.quantity) {
        res.status(400).json({
          success: false,
          message: `Insufficient stock for ${product.name}. Only ${product.stock} left.`,
        });
        return;
      }

      const regularLine = product.price * reqItem.quantity;
      const effectivePrice =
        product.discountPrice && product.discountPrice < product.price
          ? product.discountPrice
          : product.price;
      const discountApplied = Number(((product.price - effectivePrice) * reqItem.quantity).toFixed(2));
      const lineTotal = Number((effectivePrice * reqItem.quantity).toFixed(2));

      subtotal += regularLine;
      totalDiscount += discountApplied;

      orderItems.push({
        product: product._id,
        name: product.name,
        image: product.images[0] || '',
        unit: product.unit,
        store: product.store,
        storeName: product.storeName,
        unitPrice: product.price,
        discountApplied,
        quantity: reqItem.quantity,
        lineTotal,
      });
    }

    const afterDiscount = Number((subtotal - totalDiscount).toFixed(2));
    const deliveryCharge = afterDiscount >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
    const totalAmount = Number((afterDiscount + deliveryCharge).toFixed(2));
    const firstItem = orderItems[0];
    const orderNumber = `GB-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const order = await Order.create({
      orderNumber,
      customer: req.user!._id,
      customerName: req.user!.name,
      store: firstItem.store,
      storeName: firstItem.storeName,
      items: orderItems,
      deliveryAddress: parsed.deliveryAddress,
      subtotal: Number(subtotal.toFixed(2)),
      discount: Number(totalDiscount.toFixed(2)),
      deliveryCharge,
      totalAmount,
      paymentMethod: parsed.paymentMethod,
      paymentStatus: 'unpaid',
      orderStatus: 'pending',
    });

    // Decrement stock safely
    for (const item of orderItems) {
      const updated = await Product.findByIdAndUpdate(
        item.product,
        { $inc: { stock: -item.quantity } },
        { new: true },
      );
      if (updated && updated.stock <= 0) {
        updated.stock = 0;
        updated.isAvailable = false;
        await updated.save();
      }
    }

    // Create initial Payment transaction record
    const txnId = `TXN-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
    const payment = await Payment.create({
      order: order._id,
      orderNumber: order.orderNumber,
      customer: req.user!._id,
      customerName: req.user!.name,
      method: parsed.paymentMethod,
      amount: totalAmount,
      currency: 'USD',
      transactionId: txnId,
      status: 'pending',
    });

    // Clear server-side cart for Cash on Delivery
    if (parsed.paymentMethod === 'cod') {
      await Cart.findOneAndUpdate({ user: req.user!._id }, { $set: { items: [] } });
    }

    res.status(201).json({
      success: true,
      message: 'Order placed successfully.',
      data: { order, payment },
    });
  } catch (error) {
    next(error);
  }
});

// Customer views own orders
router.get('/my', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const orders = await Order.find({ customer: req.user!._id }).sort({ createdAt: -1 });
    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
});

// Customer cancels own pending order
router.patch('/:id/cancel', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const order = await Order.findOne({ _id: req.params.id, customer: req.user!._id });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }
    if (['delivered', 'cancelled'].includes(order.orderStatus)) {
      res.status(400).json({
        success: false,
        message: `Order cannot be cancelled while ${order.orderStatus}.`,
      });
      return;
    }

    order.orderStatus = 'cancelled';
    await order.save();

    // Restore stock
    for (const item of order.items) {
      await Product.findByIdAndUpdate(item.product, {
        $inc: { stock: item.quantity },
        $set: { isAvailable: true },
      });
    }

    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
});

// Manager/Admin updates order status (strict store ownership check for managers)
router.patch(
  '/:id/status',
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = statusUpdateSchema.parse(req.body);
      const order = await Order.findById(req.params.id);
      if (!order) {
        res.status(404).json({ success: false, message: 'Order not found.' });
        return;
      }

      if (req.user!.role === 'manager') {
        const store = await Store.findOne({ manager: req.user!._id });
        if (!store || String(order.store) !== String(store._id)) {
          res.status(403).json({
            success: false,
            message: 'You can only update orders assigned to your store.',
          });
          return;
        }
      }

      order.orderStatus = parsed.orderStatus;
      if (parsed.orderStatus === 'delivered' && order.paymentMethod === 'cod') {
        order.paymentStatus = 'paid';
        await Payment.findOneAndUpdate(
          { order: order._id },
          { status: 'paid', paidAt: new Date() },
        );
      }
      await order.save();

      res.json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
