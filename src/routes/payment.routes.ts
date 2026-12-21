import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Payment } from '../models/Payment.js';
import {
  createOrderCheckoutSession,
  fulfillPaidOrder,
  getStripeClient,
  markPaymentOutcome,
  recordWebhookEventOnce,
} from '../services/stripe.service.js';

const router = Router();

// Raw webhook handler (exported so app.ts can mount BEFORE express.json())
export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  const stripe = getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripe || !webhookSecret || webhookSecret.includes('your_stripe_webhook_secret')) {
    res.status(503).json({
      success: false,
      message: 'Stripe webhook is not configured yet.',
    });
    return;
  }

  const signature = req.headers['stripe-signature'];
  if (!signature || typeof signature !== 'string') {
    res.status(400).json({ success: false, message: 'Missing Stripe signature header.' });
    return;
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch (err) {
    console.error('Invalid Stripe webhook signature:', err);
    res.status(400).json({ success: false, message: 'Invalid webhook signature.' });
    return;
  }

  try {
    // Duplicate event prevention / idempotency
    const isNew = await recordWebhookEventOnce(event.id, event.type);
    if (!isNew) {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId && session.payment_status === 'paid') {
        await fulfillPaidOrder(
          orderId,
          session.id,
          typeof session.payment_intent === 'string' ? session.payment_intent : undefined,
          session.amount_total ?? undefined,
        );
      }
    } else if (event.type === 'checkout.session.expired') {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId) {
        await markPaymentOutcome(orderId, 'cancelled', session.id);
      }
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = event.data.object;
      const payment = await Payment.findOne({ paymentIntentId: intent.id });
      if (payment) {
        await markPaymentOutcome(String(payment.order), 'failed');
      }
    }

    res.status(200).json({ received: true });
  } catch (error) {
    console.error('Stripe webhook processing error:', error);
    res.status(500).json({ success: false, message: 'Webhook processing failed.' });
  }
}

router.use(authenticate);

// Create Stripe Checkout Session
router.post('/create-checkout-session', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!getStripeClient()) {
      res.status(503).json({
        success: false,
        message: 'Stripe is not configured on the server yet. Add STRIPE_SECRET_KEY to server/.env.',
      });
      return;
    }

    const schema = z.object({ orderId: z.string().min(1) });
    const parsed = schema.parse(req.body);
    const order = await Order.findOne({ _id: parsed.orderId, customer: req.user!._id });

    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    const session = await createOrderCheckoutSession(order, req.user!.email);
    res.json({ success: true, url: session.url, sessionId: session.id });
  } catch (error) {
    next(error);
  }
});

// Verify payment result — NEVER trusts success redirect alone; always checks Stripe API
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
      const stripe = getStripeClient();
      if (!stripe) {
        res.status(503).json({
          success: false,
          message: 'Stripe secret key is not configured — cannot verify payment server-side.',
        });
        return;
      }
      if (!parsed.sessionId) {
        res.status(400).json({
          success: false,
          message: 'Missing Stripe session ID. Payment cannot be marked paid without verification.',
        });
        return;
      }

      const session = await stripe.checkout.sessions.retrieve(parsed.sessionId);
      if (session.payment_status !== 'paid') {
        res.status(400).json({
          success: false,
          message: 'Stripe has not confirmed this payment as paid yet.',
        });
        return;
      }

      if (session.metadata?.orderId && session.metadata.orderId !== String(order._id)) {
        res.status(403).json({
          success: false,
          message: 'Payment session does not belong to this order.',
        });
        return;
      }

      const updated = await fulfillPaidOrder(
        String(order._id),
        session.id,
        typeof session.payment_intent === 'string' ? session.payment_intent : undefined,
        session.amount_total ?? undefined,
      );

      res.json({ success: true, message: 'Payment verified and confirmed.', data: updated });
      return;
    }

    const updated = await markPaymentOutcome(
      String(order._id),
      parsed.outcome === 'cancel' ? 'cancelled' : 'failed',
      parsed.sessionId,
    );
    res.json({ success: true, message: `Payment marked as ${parsed.outcome}.`, data: updated });
  } catch (error) {
    next(error);
  }
});

// Customer payment history
router.get('/history', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const payments = await Payment.find({ customer: req.user!._id }).sort({ createdAt: -1 });
    res.json({ success: true, data: payments });
  } catch (error) {
    next(error);
  }
});

export default router;
