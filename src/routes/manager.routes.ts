import { Router, type NextFunction, type Response } from 'express';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';

const router = Router();
router.use(authenticate, authorizeRoles('manager', 'admin'));

async function resolveManagerStore(userId: string) {
  return Store.findOne({ manager: userId });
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
          completedOrders: 0,
          totalSales: 0,
        },
      });
      return;
    }

    const [productStats, orderStats] = await Promise.all([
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
            completedOrders: {
              $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] },
            },
            totalSales: {
              $sum: {
                $cond: [{ $ne: ['$orderStatus', 'cancelled'] }, '$totalAmount', 0],
              },
            },
          },
        },
      ]),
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
      completedOrders: 0,
      totalSales: 0,
    };

    res.json({
      success: true,
      data: {
        store: { id: String(store._id), name: store.name, address: store.address },
        ...p,
        totalOrders: o.totalOrders,
        pendingOrders: o.pendingOrders,
        completedOrders: o.completedOrders,
        totalSales: Number((o.totalSales || 0).toFixed(2)),
      },
    });
  } catch (error) {
    next(error);
  }
});

// List products of manager's assigned store
router.get('/products', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const store = await resolveManagerStore(String(req.user!._id));
    if (!store) {
      res.json({ success: true, data: [] });
      return;
    }
    const products = await Product.find({ store: store._id }).sort({ createdAt: -1 });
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
