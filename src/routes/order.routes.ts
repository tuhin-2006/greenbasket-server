import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Cart } from '../models/Cart.js';
import { Coupon } from '../models/Coupon.js';
import { Order, type IOrderItem } from '../models/Order.js';
import { createNotification } from '../models/Notification.js';
import { Payment } from '../models/Payment.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { validateCouponForSubtotal } from './coupon.routes.js';

const router = Router();
router.use(authenticate);

const DELIVERY_FEE = 2.5;
const FREE_DELIVERY_THRESHOLD = 40;

const createOrderSchema = z.object({
  idempotencyKey: z.string().trim().max(120).optional(),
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
  couponCode: z.string().trim().max(30).optional(),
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

// Create store-specific orders from a single (possibly multi-store) checkout
router.post('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = createOrderSchema.parse(req.body);

    // Prevent duplicate order creation using idempotencyKey
    if (parsed.idempotencyKey) {
      const existingOrders = await Order.find({
        customer: req.user!._id,
        idempotencyKey: parsed.idempotencyKey,
      });
      if (existingOrders.length > 0) {
        res.status(200).json({
          success: true,
          message: 'Order already created for this checkout.',
          data: {
            orders: existingOrders,
            order: existingOrders[0],
            checkoutGroupId: existingOrders[0].checkoutGroupId,
          },
        });
        return;
      }
    }

    const productIds = parsed.items.map((i) => i.productId);
    const products = await Product.find({ _id: { $in: productIds } });
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    // Group validated items by storeId
    const storeGroups = new Map<
      string,
      { storeId: typeof products[0]['store']; storeName: string; items: IOrderItem[]; subtotal: number; discount: number }
    >();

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

      const storeKey = String(product.store);
      const group = storeGroups.get(storeKey) || {
        storeId: product.store,
        storeName: product.storeName,
        items: [],
        subtotal: 0,
        discount: 0,
      };

      group.items.push({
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
      group.subtotal += regularLine;
      group.discount += discountApplied;
      storeGroups.set(storeKey, group);
    }

    // Server-side coupon validation (never trust client discount totals)
    const groupsArray = Array.from(storeGroups.values());
    const combinedAfterProductDiscount = Number(
      groupsArray.reduce((sum, g) => sum + (g.subtotal - g.discount), 0).toFixed(2),
    );
    let appliedCouponCode = '';
    let totalCouponDiscount = 0;
    let couponIdToIncrement: unknown = null;

    if (parsed.couponCode && parsed.couponCode.trim()) {
      const check = await validateCouponForSubtotal(parsed.couponCode, combinedAfterProductDiscount);
      if (!check.valid) {
        res.status(400).json({ success: false, message: check.message });
        return;
      }
      appliedCouponCode = check.coupon.code;
      totalCouponDiscount = check.discountAmount;
      couponIdToIncrement = check.coupon._id;
    }

    const checkoutGroupId = `CHK-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    const createdOrders = [];
    let grandTotal = 0;
    let remainingCouponDiscount = totalCouponDiscount;

    for (let idx = 0; idx < groupsArray.length; idx++) {
      const group = groupsArray[idx];
      const afterDiscount = Number((group.subtotal - group.discount).toFixed(2));
      let groupCouponDiscount = 0;
      if (totalCouponDiscount > 0 && combinedAfterProductDiscount > 0) {
        if (idx === groupsArray.length - 1) {
          groupCouponDiscount = Number(
            Math.min(remainingCouponDiscount, afterDiscount).toFixed(2),
          );
        } else {
          const share = (afterDiscount / combinedAfterProductDiscount) * totalCouponDiscount;
          groupCouponDiscount = Number(Math.min(share, afterDiscount).toFixed(2));
          remainingCouponDiscount = Number((remainingCouponDiscount - groupCouponDiscount).toFixed(2));
        }
      }
      const afterAllDiscounts = Number(Math.max(0, afterDiscount - groupCouponDiscount).toFixed(2));
      const deliveryCharge = afterDiscount >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE;
      const totalAmount = Number((afterAllDiscounts + deliveryCharge).toFixed(2));
      grandTotal += totalAmount;

      const orderNumber = `GB-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
      const order = await Order.create({
        orderNumber,
        checkoutGroupId,
        idempotencyKey: parsed.idempotencyKey,
        customer: req.user!._id,
        customerName: req.user!.name,
        store: group.storeId,
        storeName: group.storeName,
        items: group.items,
        deliveryAddress: parsed.deliveryAddress,
        subtotal: Number(group.subtotal.toFixed(2)),
        discount: Number((group.discount + groupCouponDiscount).toFixed(2)),
        couponCode: appliedCouponCode,
        couponDiscount: groupCouponDiscount,
        deliveryCharge,
        totalAmount,
        paymentMethod: parsed.paymentMethod,
        paymentStatus: 'unpaid',
        orderStatus: 'pending',
      });

      createdOrders.push(order);

      // Decrement stock safely
      for (const item of group.items) {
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

      // Create store order payment record
      const txnId = `TXN-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
      await Payment.create({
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

      await createNotification({
        user: req.user!._id,
        title: 'Order Placed',
        message: `Your order ${order.orderNumber} from ${order.storeName} has been placed.`,
        type: 'order',
        link: '/dashboard/customer?tab=orders',
      });
    }

    if (couponIdToIncrement) {
      await Coupon.findByIdAndUpdate(couponIdToIncrement, { $inc: { usedCount: 1 } });
    }

    if (parsed.paymentMethod === 'cod') {
      await Cart.findOneAndUpdate({ user: req.user!._id }, { $set: { items: [] } });
    }

    res.status(201).json({
      success: true,
      message:
        createdOrders.length > 1
          ? `Placed ${createdOrders.length} store-specific orders successfully.`
          : 'Order placed successfully.',
      data: {
        order: createdOrders[0],
        orders: createdOrders,
        checkoutGroupId,
        grandTotal: Number(grandTotal.toFixed(2)),
      },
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

// Customer cancels eligible order
router.patch('/:id/cancel', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const order = await Order.findOne({ _id: req.params.id, customer: req.user!._id });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }
    if (!['pending', 'confirmed'].includes(order.orderStatus)) {
      res.status(400).json({
        success: false,
        message: `Order cannot be cancelled once it is ${order.orderStatus.replace(/_/g, ' ')}.`,
      });
      return;
    }

    order.orderStatus = 'cancelled';
    if (order.paymentStatus !== 'paid') {
      await Payment.findOneAndUpdate(
        { order: order._id, status: { $ne: 'paid' } },
        { $set: { status: 'cancelled' } },
      );
    }
    await order.save();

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

// Manager/Admin updates order status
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

      const previousStatus = order.orderStatus;
      order.orderStatus = parsed.orderStatus;
      if (parsed.orderStatus === 'delivered' && order.paymentMethod === 'cod') {
        order.paymentStatus = 'paid';
        await Payment.findOneAndUpdate({ order: order._id }, { status: 'paid', paidAt: new Date() });
      }
      if (parsed.orderStatus === 'cancelled' && previousStatus !== 'cancelled') {
        if (order.paymentStatus !== 'paid') {
          await Payment.findOneAndUpdate(
            { order: order._id, status: { $ne: 'paid' } },
            { $set: { status: 'cancelled' } },
          );
        }
        for (const item of order.items) {
          await Product.findByIdAndUpdate(item.product, {
            $inc: { stock: item.quantity },
            $set: { isAvailable: true },
          });
        }
      }
      await order.save();
      await createNotification({
        user: order.customer,
        title: `Order ${parsed.orderStatus.replace(/_/g, ' ')}`,
        message: `Order ${order.orderNumber} is now ${parsed.orderStatus.replace(/_/g, ' ')}.`,
        type: 'order',
        link: '/dashboard/customer?tab=orders',
      });

      res.json({ success: true, data: order });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
