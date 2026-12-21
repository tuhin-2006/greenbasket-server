import { Router, type NextFunction, type Response } from 'express';
import Stripe from 'stripe';
import { z } from 'zod';
import { env } from '../config/env.js';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Cart } from '../models/Cart.js';
import { Order } from '../models/Order.js';
import { Payment } from '../models/Payment.js';

const router = Router();
router.use(authenticate);

const checkoutSchema = z.object({
  orderId: z.string().min(1),
});

// Create Stripe Checkout Session
router.post('/create-checkout-session', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const stripeKey = process.env.STRIPE_SECRET_KEY;
    if (!stripeKey || stripeKey.includes('your_stripe_secret_key')) {
      res.status(503).json({
        success: false,
        message: 'Stripe is not configured on the server yet. Add STRIPE_SECRET_KEY to server/.env.',
      });
      return;
    }

    const parsed = checkoutSchema.parse(req.body);
    const order = await Order.findOne({ _id: parsed.orderId, customer: req.user!._id });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    const stripe = new Stripe(stripeKey);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      customer_email: req.user!.email,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            unit_amount: Math.round(order.totalAmount * 100),
            product_data: {
              name: `GreenBasket Order ${order.orderNumber}`,
              description: `${order.items.length} grocery item(s) from ${order.storeName}`,
            },
          },
          quantity: 1,
        },
      ],
      success_url: `${env.clientUrl}/payment/success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.clientUrl}/payment/cancel?orderId=${order._id}`,
      metadata: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
      },
    });

    await Payment.findOneAndUpdate(
      { order: order._id },
      { transactionId: session.id, status: 'pending' },
    );

    res.json({ success: true, url: session.url, sessionId: session.id });
  } catch (error) {
    next(error);
  }
});

// Verify payment result on callback
router.post('/verify', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const schema = z.object({
      orderId: z.string().min(1),
      sessionId: z.string().optional(),
      outcome: z.enum(['success', 'fail', 'cancel']),
    });
    const parsed = schema.parse(req.body);

    const order = await Order.findOne({ _id: parsed.orderId, customer: req.user!._id });
    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    if (parsed.outcome === 'success') {
      const stripeKey = process.env.STRIPE_SECRET_KEY;
      if (stripeKey && parsed.sessionId && !stripeKey.includes('your_stripe_secret_key')) {
        const stripe = new Stripe(stripeKey);
        const session = await stripe.checkout.sessions.retrieve(parsed.sessionId);
        if (session.payment_status !== 'paid') {
          res.status(400).json({ success: false, message: 'Payment has not been completed.' });
          return;
        }
      }

      order.paymentStatus = 'paid';
      order.orderStatus = 'confirmed';
      await order.save();

      await Payment.findOneAndUpdate(
        { order: order._id },
        {
          status: 'paid',
          paidAt: new Date(),
          ...(parsed.sessionId ? { transactionId: parsed.sessionId } : {}),
        },
      );

      await Cart.findOneAndUpdate({ user: req.user!._id }, { $set: { items: [] } });
      res.json({ success: true, message: 'Payment confirmed.', data: order });
      return;
    }

    order.paymentStatus = 'failed';
    await order.save();
    await Payment.findOneAndUpdate(
      { order: order._id },
      { status: parsed.outcome === 'cancel' ? 'cancelled' : 'failed' },
    );

    res.json({ success: true, message: `Payment marked as ${parsed.outcome}.`, data: order });
  } catch (error) {
    next(error);
  }
});

export default router;
