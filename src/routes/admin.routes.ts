import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Payment } from '../models/Payment.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';

const router = Router();
router.use(authenticate, authorizeRoles('admin'));

// Admin Dashboard Overview via MongoDB Aggregation Pipelines
router.get('/overview', async (_req, res: Response, next: NextFunction) => {
  try {
    const [
      totalCustomers,
      totalManagers,
      totalStores,
      totalProducts,
      orderStats,
      revenueStats,
      monthlyRevenue,
    ] = await Promise.all([
      User.countDocuments({ role: 'customer' }),
      User.countDocuments({ role: 'manager' }),
      Store.countDocuments(),
      Product.countDocuments(),
      Order.aggregate([
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] },
            },
            deliveredOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
            },
          },
        },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid' } },
        { $group: { _id: null, totalRevenue: { $sum: '$amount' } } },
      ]),
      Payment.aggregate([
        { $match: { status: 'paid' } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
            revenue: { $sum: '$amount' },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
    ]);

    const orders = orderStats[0] || { totalOrders: 0, pendingOrders: 0, deliveredOrders: 0 };
    const totalRevenue = Number((revenueStats[0]?.totalRevenue || 0).toFixed(2));

    res.json({
      success: true,
      data: {
        totalCustomers,
        totalStoreManagers: totalManagers,
        totalStores,
        totalProducts,
        totalOrders: orders.totalOrders,
        pendingOrders: orders.pendingOrders,
        deliveredOrders: orders.deliveredOrders,
        totalRevenue,
        monthlyRevenue,
      },
    });
  } catch (error) {
    next(error);
  }
});

// View all Store Managers
router.get('/managers', async (_req, res: Response, next: NextFunction) => {
  try {
    const managers = await User.find({ role: 'manager' })
      .select('name email avatarUrl status storeName createdAt')
      .sort({ createdAt: -1 });
    res.json({ success: true, data: managers });
  } catch (error) {
    next(error);
  }
});

// Activate / approve / deactivate Store Manager account
router.patch('/managers/:id/status', async (req, res: Response, next: NextFunction) => {
  try {
    const schema = z.object({ status: z.enum(['active', 'suspended', 'pending']) });
    const parsed = schema.parse(req.body);
    const manager = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'manager' },
      { status: parsed.status },
      { new: true },
    ).select('name email status storeName');

    if (!manager) {
      res.status(404).json({ success: false, message: 'Store Manager not found.' });
      return;
    }

    res.json({ success: true, data: manager });
  } catch (error) {
    next(error);
  }
});

// View & filter payment transactions
router.get('/transactions', async (req, res: Response, next: NextFunction) => {
  try {
    const filter: Record<string, unknown> = {};
    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }
    const transactions = await Payment.find(filter).sort({ createdAt: -1 }).limit(100);
    res.json({ success: true, data: transactions });
  } catch (error) {
    next(error);
  }
});

export default router;
