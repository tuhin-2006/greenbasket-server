import { Router, type NextFunction, type Response } from 'express';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Product } from '../models/Product.js';
import { ensureManagerStore } from '../utils/store.js';

const router = Router();
router.use(authenticate, authorizeRoles('manager', 'admin'));

async function resolveManagerStore(userId: string) {
  return ensureManagerStore(userId);
}

// Store Manager Overview (strictly scoped to assigned store)
router.get('/overview', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const store = await resolveManagerStore(String(req.user!._id));
    if (!store) {
      res.json({
        success: true,
        data: {
          store: null,
          totalProducts: 0,
          availableProducts: 0,
          lowStockProducts: 0,
          outOfStockProducts: 0,
          totalOrders: 0,
          pendingOrders: 0,
          inProgressOrders: 0,
          completedOrders: 0,
          cancelledOrders: 0,
          totalSales: 0,
          recentOrders: [],
        },
      });
      return;
    }

    const [productStats, orderStats, recentOrders] = await Promise.all([
      Product.aggregate([
        { $match: { store: store._id } },
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            availableProducts: {
              $sum: { $cond: [{ $gt: ['$stock', 0] }, 1, 0] },
            },
            lowStockProducts: {
              $sum: {
                $cond: [{ $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', 5] }] }, 1, 0],
              },
            },
            outOfStockProducts: {
              $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] },
            },
          },
        },
      ]),
      Order.aggregate([
        { $match: { store: store._id } },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'pending'] }, 1, 0] },
            },
            inProgressOrders: {
              $sum: {
                $cond: [
                  {
                    $in: [
                      '$orderStatus',
                      ['confirmed', 'processing', 'ready_for_delivery', 'out_for_delivery'],
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            completedOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
            },
            cancelledOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'cancelled'] }, 1, 0] },
            },
            totalSales: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $ne: ['$orderStatus', 'cancelled'] },
                      { $eq: ['$paymentStatus', 'paid'] },
                    ],
                  },
                  '$totalAmount',
                  0,
                ],
              },
            },
          },
        },
      ]),
      Order.find({ store: store._id }).sort({ createdAt: -1 }).limit(5),
    ]);

    const p = productStats[0] || {
      totalProducts: 0,
      availableProducts: 0,
      lowStockProducts: 0,
      outOfStockProducts: 0,
    };
    const o = orderStats[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      inProgressOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      totalSales: 0,
    };

    res.json({
      success: true,
      data: {
        store: {
          id: String(store._id),
          name: store.name,
          address: store.address,
          description: store.description || '',
          contact: store.contact || '',
          logo: store.logo || '',
        },
        ...p,
        totalOrders: o.totalOrders,
        pendingOrders: o.pendingOrders,
        inProgressOrders: o.inProgressOrders,
        completedOrders: o.completedOrders,
        cancelledOrders: o.cancelledOrders,
        totalSales: Number((o.totalSales || 0).toFixed(2)),
        recentOrders,
      },
    });
  } catch (error) {
    next(error);
  }
});

// List products of manager's assigned store (search, category filter, pagination)
router.get('/products', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const store = await resolveManagerStore(String(req.user!._id));
    if (!store) {
      res.json({
        success: true,
        data: [],
        pagination: { total: 0, page: 1, limit: 10, totalPages: 1 },
      });
      return;
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
    const filter: Record<string, unknown> = { store: store._id };

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const regex = new RegExp(req.query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.name = regex;
    }
    if (typeof req.query.category === 'string' && req.query.category.trim()) {
      filter.categoryName = req.query.category.trim();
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
      data: products.map((p) => ({
        _id: String(p._id),
        name: p.name,
        description: p.description,
        category: p.categoryName,
        storeName: p.storeName,
        price: p.price,
        discountPrice: p.discountPrice,
        unit: p.unit,
        stock: p.stock,
        image: p.images[0] || '',
        images: p.images,
        isAvailable: p.isAvailable,
        isFeatured: p.isFeatured,
      })),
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

// List incoming orders for manager's assigned store
router.get('/orders', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const store = await resolveManagerStore(String(req.user!._id));
    if (!store) {
      res.json({ success: true, data: [] });
      return;
    }
    const orders = await Order.find({ store: store._id }).sort({ createdAt: -1 });
    res.json({ success: true, data: orders });
  } catch (error) {
    next(error);
  }
});

export default router;
