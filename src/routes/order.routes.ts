import { Router, type NextFunction, type Response } from 'express';
import mongoose from 'mongoose';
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

    // Merge duplicate productIds in the request so stock validation can't be bypassed
    const aggregatedItems = new Map<string, number>();
    for (const item of parsed.items) {
      if (!mongoose.Types.ObjectId.isValid(item.productId)) {
        res.status(400).json({ success: false, message: 'Invalid product ID in order.' });
        return;
      }
      aggregatedItems.set(
        item.productId,
        (aggregatedItems.get(item.productId) || 0) + item.quantity,
      );
    }
    const normalizedItems = Array.from(aggregatedItems.entries()).map(([productId, quantity]) => ({
      productId,
      quantity,
    }));

    const productIds = normalizedItems.map((i) => i.productId);
    const products = await Product.find({ _id: { $in: productIds } });
    const productMap = new Map(products.map((p) => [String(p._id), p]));

    // Group validated items by storeId
    const storeGroups = new Map<
      string,
      {
        storeId: (typeof products)[0]['store'];
        storeName: string;
        items: IOrderItem[];
        subtotal: number;
        discount: number;
      }
    >();

    for (const reqItem of normalizedItems) {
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
      const discountApplied = Number(
        ((product.price - effectivePrice) * reqItem.quantity).toFixed(2),
      );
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
      const check = await validateCouponForSubtotal(
        parsed.couponCode,
        combinedAfterProductDiscount,
      );
      if (!check.valid) {
        res.status(400).json({ success: false, message: check.message });
        return;
      }
      // Atomically reserve one coupon usage slot to prevent concurrent limit bypass
      const reservedCoupon = await Coupon.findOneAndUpdate(
        {
          _id: check.coupon._id,
          isActive: true,
          $or: [{ usageLimit: null }, { $expr: { $lt: ['$usedCount', '$usageLimit'] } }],
        },
        { $inc: { usedCount: 1 } },
        { new: true },
      );
      if (!reservedCoupon) {
        res
          .status(400)
          .json({ success: false, message: 'This coupon has reached its usage limit.' });
        return;
      }
      appliedCouponCode = check.coupon.code;
      totalCouponDiscount = check.discountAmount;
      couponIdToIncrement = reservedCoupon._id;
    }

    // Atomically reserve stock for every line item before creating orders (with rollback on shortfall)
    const decrementedItems: Array<{ product: mongoose.Types.ObjectId; quantity: number }> = [];
    for (const reqItem of normalizedItems) {
      const reserved = await Product.findOneAndUpdate(
        { _id: reqItem.productId, stock: { $gte: reqItem.quantity } },
        { $inc: { stock: -reqItem.quantity } },
        { new: true },
      );
      if (!reserved) {
        // Roll back any already-reserved stock and coupon usage
        await Promise.all(
          decrementedItems.map((d) =>
            Product.findByIdAndUpdate(d.product, {
              $inc: { stock: d.quantity },
              $set: { isAvailable: true },
            }),
          ),
        );
        if (couponIdToIncrement) {
          await Coupon.findByIdAndUpdate(couponIdToIncrement, { $inc: { usedCount: -1 } });
        }
        const prod = productMap.get(reqItem.productId);
        res.status(400).json({
          success: false,
          message: `Insufficient stock for ${prod?.name || 'one of the products'}. Please update your cart.`,
        });
        return;
      }
      if (reserved.stock <= 0) {
        reserved.stock = 0;
        reserved.isAvailable = false;
        await reserved.save();
      }
      decrementedItems.push({ product: reserved._id, quantity: reqItem.quantity });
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
          groupCouponDiscount = Number(Math.min(remainingCouponDiscount, afterDiscount).toFixed(2));
        } else {
          const share = (afterDiscount / combinedAfterProductDiscount) * totalCouponDiscount;
          groupCouponDiscount = Number(Math.min(share, afterDiscount).toFixed(2));
          remainingCouponDiscount = Number(
            (remainingCouponDiscount - groupCouponDiscount).toFixed(2),
          );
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

      const storeDoc = await Store.findById(group.storeId).select('manager');
      if (storeDoc?.manager) {
        await createNotification({
          user: storeDoc.manager,
          title: 'New Store Order',
          message: `Order ${order.orderNumber} ($${totalAmount.toFixed(2)}) received from ${req.user!.name}.`,
          type: 'order',
          link: '/dashboard/manager?tab=orders',
        });
      }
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

// Customer cancels eligible order (atomic guard prevents double stock restore)
router.patch('/:id/cancel', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const order = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        customer: req.user!._id,
        orderStatus: { $in: ['pending', 'confirmed'] },
      },
      { $set: { orderStatus: 'cancelled' } },
      { new: true },
    );

    if (!order) {
      const existing = await Order.findOne({ _id: req.params.id, customer: req.user!._id });
      if (!existing) {
        res.status(404).json({ success: false, message: 'Order not found.' });
        return;
      }
      res.status(400).json({
        success: false,
        message: `Order cannot be cancelled once it is ${existing.orderStatus.replace(/_/g, ' ')}.`,
      });
      return;
    }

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

    res.json({ success: true, data: order });
  } catch (error) {
    next(error);
  }
});

// Manager/Admin updates order status (enforces valid state transitions & single stock restore)
const TERMINAL_ORDER_STATUSES = new Set(['delivered', 'cancelled']);

router.patch(
  '/:id/status',
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = statusUpdateSchema.parse(req.body);
      const existing = await Order.findById(req.params.id);
      if (!existing) {
        res.status(404).json({ success: false, message: 'Order not found.' });
        return;
      }

      if (req.user!.role === 'manager') {
        const store = await Store.findOne({ manager: req.user!._id });
        if (!store || String(existing.store) !== String(store._id)) {
          res.status(403).json({
            success: false,
            message: 'You can only update orders assigned to your store.',
          });
          return;
        }
      }

      if (existing.orderStatus === parsed.orderStatus) {
        res.json({ success: true, data: existing });
        return;
      }

      if (TERMINAL_ORDER_STATUSES.has(existing.orderStatus)) {
        res.status(400).json({
          success: false,
          message: `Cannot change status of an order that is already ${existing.orderStatus}.`,
        });
        return;
      }

      const updateSet: Record<string, unknown> = { orderStatus: parsed.orderStatus };
      if (parsed.orderStatus === 'delivered' && existing.paymentMethod === 'cod') {
        updateSet.paymentStatus = 'paid';
      }

      const order = await Order.findOneAndUpdate(
        { _id: existing._id, orderStatus: existing.orderStatus },
        { $set: updateSet },
        { new: true },
      );

      if (!order) {
        res.status(409).json({
          success: false,
          message: 'Order status was changed concurrently. Please refresh and try again.',
        });
        return;
      }

      if (parsed.orderStatus === 'delivered' && order.paymentMethod === 'cod') {
        await Payment.findOneAndUpdate(
          { order: order._id },
          { status: 'paid', paidAt: new Date() },
        );
      }
      if (parsed.orderStatus === 'cancelled') {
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
