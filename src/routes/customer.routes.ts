import { Router, type NextFunction, type Response } from 'express';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';

const router = Router();
router.use(authenticate);

// Customer Dashboard Overview via MongoDB Aggregation
router.get('/overview', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const [stats, recentOrders] = await Promise.all([
      Order.aggregate([
        { $match: { customer: req.user!._id } },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            pendingOrders: {
              $sum: {
                $cond: [
                  {
                    $in: [
                      '$orderStatus',
                      [
                        'pending',
                        'confirmed',
                        'processing',
                        'ready_for_delivery',
                        'out_for_delivery',
                      ],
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
            totalSpent: {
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
      Order.find({ customer: req.user!._id }).sort({ createdAt: -1 }).limit(5),
    ]);

    const s = stats[0] || {
      totalOrders: 0,
      pendingOrders: 0,
      completedOrders: 0,
      cancelledOrders: 0,
      totalSpent: 0,
    };

    res.json({
      success: true,
      data: {
        ...s,
        totalSpent: Number((s.totalSpent || 0).toFixed(2)),
        recentOrders,
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
