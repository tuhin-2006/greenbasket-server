import Stripe from 'stripe';
import { env } from '../config/env.js';
import { Cart } from '../models/Cart.js';
import { Order, type IOrder } from '../models/Order.js';
import { createNotification } from '../models/Notification.js';
import { Payment } from '../models/Payment.js';
import { WebhookEvent } from '../models/WebhookEvent.js';

export function getStripeClient(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key.includes('your_stripe_secret_key')) {
    return null;
  }
  return new Stripe(key);
}

export async function createOrderCheckoutSession(order: IOrder, customerEmail: string) {
  const stripe = getStripeClient();
  if (!stripe) {
    throw new Error('Stripe is not configured on the server. Set STRIPE_SECRET_KEY in server/.env.');
  }

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: customerEmail,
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
      customerId: String(order.customer),
    },
  });

  await Payment.findOneAndUpdate(
    { order: order._id },
    {
      stripeSessionId: session.id,
      transactionId: session.id,
      status: 'pending',
    },
  );

  return session;
}

export async function fulfillPaidOrder(
  orderId: string,
  stripeSessionId?: string,
  paymentIntentId?: string,
  amountReceivedCents?: number,
) {
  const order = await Order.findById(orderId);
  if (!order) return null;

  // Idempotency: if already paid, do not mutate again
  if (order.paymentStatus === 'paid') {
    return order;
  }

  // Server-side amount verification when provided by Stripe
  if (typeof amountReceivedCents === 'number') {
    const expectedCents = Math.round(order.totalAmount * 100);
    if (amountReceivedCents < expectedCents) {
      throw new Error(`Payment amount mismatch: expected ${expectedCents}, received ${amountReceivedCents}.`);
    }
  }

  order.paymentStatus = 'paid';
  if (order.orderStatus === 'pending') {
    order.orderStatus = 'confirmed';
  }
  await order.save();

  await Payment.findOneAndUpdate(
    { order: order._id },
    {
      status: 'paid',
      paidAt: new Date(),
      ...(stripeSessionId ? { stripeSessionId, transactionId: stripeSessionId } : {}),
      ...(paymentIntentId ? { paymentIntentId } : {}),
    },
  );

  // Clear customer's cart only after verified payment confirmation
  await Cart.findOneAndUpdate({ user: order.customer }, { $set: { items: [] } });
  await createNotification({
    user: order.customer,
    title: 'Payment Successful',
    message: `Payment verified for order ${order.orderNumber} ($${order.totalAmount.toFixed(2)}).`,
    type: 'payment',
    link: '/dashboard/customer?tab=orders',
  });
  return order;
}

export async function markPaymentOutcome(
  orderId: string,
  outcome: 'failed' | 'cancelled',
  stripeSessionId?: string,
) {
  const order = await Order.findById(orderId);
  if (!order || order.paymentStatus === 'paid') return order;

  order.paymentStatus = 'failed';
  await order.save();

  await Payment.findOneAndUpdate(
    { order: order._id },
    {
      status: outcome,
      ...(stripeSessionId ? { stripeSessionId } : {}),
    },
  );

  return order;
}

export async function recordWebhookEventOnce(eventId: string, type: string): Promise<boolean> {
  const existing = await WebhookEvent.findOne({ eventId });
  if (existing) return false;
  await WebhookEvent.create({ eventId, type });
  return true;
}
