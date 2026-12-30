import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { createNotification } from '../models/Notification.js';
import { Payment } from '../models/Payment.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';
import { User } from '../models/User.js';
import { toSlug } from '../utils/slug.js';
import { ensureManagerStore } from '../utils/store.js';

const router = Router();
router.use(authenticate, authorizeRoles('admin'));

// Admin Overview with full MongoDB Aggregation Pipelines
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
      categoryDistribution,
      orderStatusBreakdown,
      recentOrders,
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
            pendingOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] } },
            deliveredOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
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
            _id: {
              $dateToString: { format: '%Y-%m', date: { $ifNull: ['$paidAt', '$createdAt'] } },
            },
            revenue: { $sum: '$amount' },
            transactions: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      Product.aggregate([
        { $group: { _id: '$categoryName', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Order.aggregate([
        { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      Order.find()
        .sort({ createdAt: -1 })
        .limit(5)
        .select(
          'orderNumber customerName storeName totalAmount orderStatus paymentStatus createdAt',
        ),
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
        categoryDistribution: categoryDistribution.map((c) => ({
          name: c._id || 'Other',
          value: c.count,
        })),
        orderStatusBreakdown: orderStatusBreakdown.map((o) => ({ name: o._id, value: o.count })),
        recentOrders,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Store Managers
router.get('/managers', async (req, res: Response, next: NextFunction) => {
  try {
    const filter: Record<string, unknown> = { role: 'manager' };
    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { email: regex }, { storeName: regex }];
    }
    const managers = await User.find(filter)
      .select('name email avatarUrl status storeName createdAt')
      .sort({ createdAt: -1 });
    res.json({ success: true, data: managers });
  } catch (error) {
    next(error);
  }
});

router.patch('/managers/:id/status', async (req, res: Response, next: NextFunction) => {
  try {
    const parsed = z.object({ status: z.enum(['active', 'suspended', 'pending']) }).parse(req.body);
    const manager = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'manager' },
      { status: parsed.status },
      { new: true },
    ).select('name email status storeName');

    if (!manager) {
      res.status(404).json({ success: false, message: 'Store Manager not found.' });
      return;
    }
    if (parsed.status === 'active') {
      await ensureManagerStore(manager._id);
    }
    await createNotification({
      user: manager._id,
      title: parsed.status === 'active' ? 'Manager Account Approved' : 'Account Status Updated',
      message: `Your Store Manager account status is now "${parsed.status}".`,
      type: 'account',
      link: '/dashboard/manager',
    });
    res.json({ success: true, data: manager });
  } catch (error) {
    next(error);
  }
});

// All Users (customers & managers)
router.get('/users', async (req, res: Response, next: NextFunction) => {
  try {
    const filter: Record<string, unknown> = { role: { $in: ['customer', 'manager'] } };
    if (typeof req.query.role === 'string' && ['customer', 'manager'].includes(req.query.role)) {
      filter.role = req.query.role;
    }
    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ name: regex }, { email: regex }];
    }
    const users = await User.find(filter)
      .select('name email role status storeName createdAt')
      .sort({ createdAt: -1 })
      .limit(100);
    res.json({ success: true, data: users });
  } catch (error) {
    next(error);
  }
});

router.patch('/users/:id/status', async (req, res: Response, next: NextFunction) => {
  try {
    const parsed = z.object({ status: z.enum(['active', 'suspended', 'pending']) }).parse(req.body);
    const user = await User.findOneAndUpdate(
      { _id: req.params.id, role: { $in: ['customer', 'manager'] } },
      { status: parsed.status },
      { new: true },
    ).select('name email role status');

    if (!user) {
      res
        .status(404)
        .json({ success: false, message: 'User not found or cannot modify admin account.' });
      return;
    }
    if (user.role === 'manager' && parsed.status === 'active') {
      await ensureManagerStore(user._id);
    }
    res.json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
});

// Stores Management
router.get('/stores', async (_req, res: Response, next: NextFunction) => {
  try {
    const stores = await Store.find().populate('manager', 'name email').sort({ createdAt: -1 });
    res.json({ success: true, data: stores });
  } catch (error) {
    next(error);
  }
});

router.post('/stores', async (req, res: Response, next: NextFunction) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(100),
      managerId: z.string().min(1),
      description: z.string().trim().max(500).optional(),
      address: z.string().trim().min(5).max(250),
      contact: z.string().trim().max(40).optional(),
    });
    const parsed = schema.parse(req.body);
    const slug = `${toSlug(parsed.name)}-${Date.now().toString(36)}`;
    const store = await Store.create({
      name: parsed.name,
      slug,
      manager: parsed.managerId,
      description: parsed.description || '',
      address: parsed.address,
      contact: parsed.contact || '',
      status: 'active',
    });
    await User.findByIdAndUpdate(parsed.managerId, { storeName: store.name, status: 'active' });
    res.status(201).json({ success: true, data: store });
  } catch (error) {
    next(error);
  }
});

router.patch('/stores/:id', async (req, res: Response, next: NextFunction) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(100).optional(),
      managerId: z.string().min(1).optional(),
      address: z.string().trim().min(5).max(250).optional(),
      contact: z.string().trim().max(40).optional(),
      status: z.enum(['active', 'inactive', 'pending']).optional(),
    });
    const parsed = schema.parse(req.body);
    const update: Record<string, unknown> = {};
    if (parsed.name !== undefined) update.name = parsed.name;
    if (parsed.address !== undefined) update.address = parsed.address;
    if (parsed.contact !== undefined) update.contact = parsed.contact;
    if (parsed.status !== undefined) update.status = parsed.status;
    if (parsed.managerId !== undefined) update.manager = parsed.managerId;

    const store = await Store.findByIdAndUpdate(req.params.id, update, { new: true }).populate(
      'manager',
      'name email',
    );
    if (!store) {
      res.status(404).json({ success: false, message: 'Store not found.' });
      return;
    }
    if (parsed.managerId) {
      await User.findByIdAndUpdate(parsed.managerId, { storeName: store.name, status: 'active' });
    }
    res.json({ success: true, data: store });
  } catch (error) {
    next(error);
  }
});

router.delete('/stores/:id', async (req, res: Response, next: NextFunction) => {
  try {
    const deleted = await Store.findByIdAndDelete(req.params.id);
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Store not found.' });
      return;
    }
    res.json({ success: true, message: 'Store deleted.' });
  } catch (error) {
    next(error);
  }
});

// Products (Admin view all with search & pagination)
router.get('/products', async (req, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const filter: Record<string, unknown> = {};
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.name = regex;
    }
    const [products, total] = await Promise.all([
      Product.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Product.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: products,
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    next(error);
  }
});

// All Orders across all stores (Admin view with search, store/date/payment filters, sort, summary & pagination)
router.get('/orders', async (req, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const filter: Record<string, unknown> = {};

    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.orderStatus = req.query.status.trim();
    }
    if (typeof req.query.paymentStatus === 'string' && req.query.paymentStatus.trim()) {
      filter.paymentStatus = req.query.paymentStatus.trim();
    }
    if (
      typeof req.query.paymentMethod === 'string' &&
      ['stripe', 'cod'].includes(req.query.paymentMethod)
    ) {
      filter.paymentMethod = req.query.paymentMethod;
    }
    if (typeof req.query.store === 'string' && req.query.store.trim()) {
      filter.storeName = req.query.store.trim();
    }
    if (typeof req.query.dateFrom === 'string' || typeof req.query.dateTo === 'string') {
      const range: Record<string, Date> = {};
      if (typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()) {
        const from = new Date(`${req.query.dateFrom.trim()}T00:00:00.000Z`);
        if (!Number.isNaN(from.getTime())) range.$gte = from;
      }
      if (typeof req.query.dateTo === 'string' && req.query.dateTo.trim()) {
        const to = new Date(`${req.query.dateTo.trim()}T23:59:59.999Z`);
        if (!Number.isNaN(to.getTime())) range.$lte = to;
      }
      if (Object.keys(range).length > 0) filter.createdAt = range;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { orderNumber: regex },
        { customerName: regex },
        { storeName: regex },
        { 'deliveryAddress.phone': regex },
      ];
    }

    let sortOption: Record<string, 1 | -1> = { createdAt: -1 };
    if (req.query.sort === 'oldest') sortOption = { createdAt: 1 };
    else if (req.query.sort === 'amount_desc') sortOption = { totalAmount: -1 };
    else if (req.query.sort === 'amount_asc') sortOption = { totalAmount: 1 };

    const [orders, total, summaryAgg, filteredAgg, stores] = await Promise.all([
      Order.find(filter)
        .sort(sortOption)
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter),
      Order.aggregate([
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] } },
            confirmedOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'confirmed'] }, 1, 0] } },
            processingOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'processing'] }, 1, 0] } },
            readyOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'ready_for_delivery'] }, 1, 0] },
            },
            outForDeliveryOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'out_for_delivery'] }, 1, 0] },
            },
            deliveredOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
            cancelledOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 1, 0] } },
          },
        },
      ]),
      Order.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            filteredRevenue: { $sum: '$totalAmount' },
          },
        },
      ]),
      Store.find().select('name').sort({ name: 1 }),
    ]);

    const s = summaryAgg[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      confirmedOrders: 0,
      processingOrders: 0,
      readyOrders: 0,
      outForDeliveryOrders: 0,
      deliveredOrders: 0,
      cancelledOrders: 0,
    };
    const inProgressOrders =
      s.confirmedOrders + s.processingOrders + s.readyOrders + s.outForDeliveryOrders;

    res.json({
      success: true,
      data: orders,
      stores: stores.map((st) => ({ _id: String(st._id), name: st.name })),
      summary: {
        totalOrders: s.totalOrders,
        pendingOrders: s.pendingOrders,
        confirmedOrders: s.confirmedOrders,
        processingOrders: s.processingOrders,
        readyOrders: s.readyOrders,
        outForDeliveryOrders: s.outForDeliveryOrders,
        inProgressOrders,
        deliveredOrders: s.deliveredOrders,
        cancelledOrders: s.cancelledOrders,
        filteredCount: total,
        filteredRevenue: Number((filteredAgg[0]?.filteredRevenue || 0).toFixed(2)),
      },
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    next(error);
  }
});

// Transactions with search, status/method filter, summary & pagination
router.get('/transactions', async (req, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const filter: Record<string, unknown> = {};

    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      filter.status = req.query.status.trim();
    }
    if (typeof req.query.method === 'string' && ['stripe', 'cod'].includes(req.query.method)) {
      filter.method = req.query.method;
    }
    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [{ transactionId: regex }, { orderNumber: regex }, { customerName: regex }];
    }

    const [transactions, total, summaryAgg] = await Promise.all([
      Payment.find(filter)
        .populate(
          'order',
          'storeName orderStatus paymentStatus deliveryAddress items subtotal discount deliveryCharge totalAmount',
        )
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Payment.countDocuments(filter),
      Payment.aggregate([
        {
          $group: {
            _id: null,
            totalCount: { $sum: 1 },
            paidAmount: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, '$amount', 0] } },
            paidCount: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] } },
            pendingCount: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
            issueCount: {
              $sum: { $cond: [{ $in: ['$status', ['failed', 'cancelled', 'refunded']] }, 1, 0] },
            },
          },
        },
      ]),
    ]);

    const summary = summaryAgg[0] || {
      totalCount: 0,
      paidAmount: 0,
      paidCount: 0,
      pendingCount: 0,
      issueCount: 0,
    };

    res.json({
      success: true,
      data: transactions,
      summary: {
        totalCount: summary.totalCount,
        paidAmount: Number((summary.paidAmount || 0).toFixed(2)),
        paidCount: summary.paidCount,
        pendingCount: summary.pendingCount,
        issueCount: summary.issueCount,
      },
      pagination: { total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
