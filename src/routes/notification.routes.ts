import { Router, type NextFunction, type Response } from 'express';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Notification } from '../models/Notification.js';

const router = Router();
router.use(authenticate);

router.get('/', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const [items, unreadCount] = await Promise.all([
      Notification.find({ user: req.user!._id }).sort({ createdAt: -1 }).limit(30),
      Notification.countDocuments({ user: req.user!._id, isRead: false }),
    ]);
    res.json({ success: true, data: items, unreadCount });
  } catch (error) {
    next(error);
  }
});

router.patch('/read-all', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await Notification.updateMany(
      { user: req.user!._id, isRead: false },
      { $set: { isRead: true } },
    );
    res.json({ success: true, message: 'All notifications marked as read.' });
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/read', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const updated = await Notification.findOneAndUpdate(
      { _id: req.params.id, user: req.user!._id },
      { $set: { isRead: true } },
      { new: true },
    );
    if (!updated) {
      res.status(404).json({ success: false, message: 'Notification not found.' });
      return;
    }
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const deleted = await Notification.findOneAndDelete({
      _id: req.params.id,
      user: req.user!._id,
    });
    if (!deleted) {
      res.status(404).json({ success: false, message: 'Notification not found.' });
      return;
    }
    res.json({ success: true, message: 'Notification deleted.' });
  } catch (error) {
    next(error);
  }
});

export default router;
