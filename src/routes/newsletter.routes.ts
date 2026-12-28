import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { NewsletterSubscriber } from '../models/NewsletterSubscriber.js';

const router = Router();

const newsletterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { success: false, message: 'Too many subscription attempts. Please try again later.' },
});

const subscribeSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
});

router.post('/', newsletterLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = subscribeSchema.parse(req.body);
    const existing = await NewsletterSubscriber.findOne({ email });
    if (existing) {
      res.status(200).json({
        success: true,
        alreadySubscribed: true,
        message: 'You are already subscribed to GreenBasket updates.',
      });
      return;
    }

    await NewsletterSubscriber.create({ email });
    res.status(201).json({
      success: true,
      alreadySubscribed: false,
      message: 'Thanks for subscribing to weekly fresh deals!',
    });
  } catch (error) {
    next(error);
  }
});

export default router;
