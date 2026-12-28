import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, type AuthRequest } from '../middlewares/auth.middleware.js';
import { Order } from '../models/Order.js';
import { Payment } from '../models/Payment.js';
import {
  createOrderCheckoutSession,
  fulfillPaidOrders,
  getStripeClient,
  markPaymentOutcomeForOrders,
  recordWebhookEventOnce,
  releaseWebhookEvent,
} from '../services/stripe.service.js';

const router = Router();

function parseMetadataOrderIds(metadata?: Record<string, string> | null): string[] {
  if (!metadata) return [];
  if (metadata.orderIds) {
    return metadata.orderIds
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
  }
  return metadata.orderId ? [metadata.orderId] : [];
}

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

  let eventIdToRelease: string | null = null;
  try {
    // Duplicate event prevention / idempotency (atomic create)
    const isNew = await recordWebhookEventOnce(event.id, event.type);
    if (!isNew) {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }
    eventIdToRelease = event.id;

    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const orderIds = parseMetadataOrderIds(session.metadata);
      if (orderIds.length > 0 && session.payment_status === 'paid') {
        await fulfillPaidOrders(
          orderIds,
          session.id,
          typeof session.payment_intent === 'string' ? session.payment_intent : undefined,
          session.amount_total ?? undefined,
        );
      }
    } else if (event.type === 'checkout.session.expired') {
      const session = event.data.object;
      const orderIds = parseMetadataOrderIds(session.metadata);
      if (orderIds.length > 0) {
        await markPaymentOutcomeForOrders(orderIds, 'cancelled', session.id);
      }
    } else if (event.type === 'payment_intent.payment_failed') {
      const intent = event.data.object;
      const payments = await Payment.find({ paymentIntentId: intent.id });
      if (payments.length > 0) {
        await markPaymentOutcomeForOrders(
          payments.map((p) => String(p.order)),
          'failed',
        );
      }
    }

    res.status(200).json({ received: true });
  } catch (error) {
    if (eventIdToRelease) {
      await releaseWebhookEvent(eventIdToRelease).catch((releaseErr) => {
        console.error('Failed to release webhook event after error:', releaseErr);
      });
    }
    console.error('Stripe webhook processing error:', error);
    res.status(500).json({ success: false, message: 'Webhook processing failed.' });
  }
}

router.use(authenticate);

// Create Stripe Checkout Session (supports single order OR multi-store checkoutGroupId)
router.post(
  '/create-checkout-session',
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!getStripeClient()) {
        res.status(503).json({
          success: false,
          message:
            'Stripe is not configured on the server yet. Add STRIPE_SECRET_KEY to server/.env.',
        });
        return;
      }

      const schema = z
        .object({
          orderId: z.string().min(1).optional(),
          checkoutGroupId: z.string().min(1).optional(),
        })
        .refine((data) => Boolean(data.orderId || data.checkoutGroupId), {
          message: 'Either orderId or checkoutGroupId is required.',
        });
      const parsed = schema.parse(req.body);

      const filter: Record<string, unknown> = { customer: req.user!._id };
      if (parsed.checkoutGroupId) {
        filter.checkoutGroupId = parsed.checkoutGroupId;
      } else if (parsed.orderId) {
        filter._id = parsed.orderId;
      }

      const orders = await Order.find(filter).sort({ createdAt: 1 });
      if (orders.length === 0) {
        res.status(404).json({ success: false, message: 'Order not found.' });
        return;
      }

      const payableOrders = orders.filter(
        (o) => o.orderStatus !== 'cancelled' && o.paymentStatus !== 'paid',
      );
      if (payableOrders.length === 0) {
        res.status(400).json({
          success: false,
          message: 'These orders are already paid or cancelled.',
        });
        return;
      }

      const session = await createOrderCheckoutSession(payableOrders, req.user!.email);
      res.json({ success: true, url: session.url, sessionId: session.id });
    } catch (error) {
      next(error);
    }
  },
);

// Verify payment result — NEVER trusts success redirect alone; always checks Stripe API
router.post('/verify', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const schema = z
      .object({
        orderId: z.string().min(1).optional(),
        checkoutGroupId: z.string().min(1).optional(),
        sessionId: z.string().optional(),
        outcome: z.enum(['success', 'fail', 'cancel']),
      })
      .refine((data) => Boolean(data.orderId || data.checkoutGroupId), {
        message: 'Either orderId or checkoutGroupId is required.',
      });
    const parsed = schema.parse(req.body);

    const filter: Record<string, unknown> = { customer: req.user!._id };
    if (parsed.checkoutGroupId) {
      filter.checkoutGroupId = parsed.checkoutGroupId;
    } else if (parsed.orderId) {
      filter._id = parsed.orderId;
    }

    const orders = await Order.find(filter);
    if (orders.length === 0) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    const targetOrderIds = orders.map((o) => String(o._id));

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

      const sessionOrderIds = parseMetadataOrderIds(session.metadata);
      const belongsToCustomer =
        session.metadata?.customerId === String(req.user!._id) &&
        targetOrderIds.every((id) => sessionOrderIds.length === 0 || sessionOrderIds.includes(id));
      if (!belongsToCustomer) {
        res.status(403).json({
          success: false,
          message: 'Payment session does not belong to this order.',
        });
        return;
      }

      const ownedOrderIds = await Order.find({
        _id: { $in: sessionOrderIds.length > 0 ? sessionOrderIds : targetOrderIds },
        customer: req.user!._id,
      }).distinct('_id');

      const updated = await fulfillPaidOrders(
        ownedOrderIds.map((id) => String(id)),
        session.id,
        typeof session.payment_intent === 'string' ? session.payment_intent : undefined,
        session.amount_total ?? undefined,
      );

      res.json({
        success: true,
        message: 'Payment verified and confirmed.',
        data: updated[0] ?? null,
        orders: updated,
      });
      return;
    }

    const eligibleForFailureIds = orders
      .filter((o) => o.paymentStatus !== 'paid' && o.orderStatus !== 'cancelled')
      .map((o) => String(o._id));

    const updated =
      eligibleForFailureIds.length > 0
        ? await markPaymentOutcomeForOrders(
            eligibleForFailureIds,
            parsed.outcome === 'cancel' ? 'cancelled' : 'failed',
            parsed.sessionId,
          )
        : orders;
    res.json({
      success: true,
      message: `Payment marked as ${parsed.outcome}.`,
      data: updated[0] ?? null,
      orders: updated,
    });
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
