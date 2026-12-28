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

export async function createOrderCheckoutSession(
  orderOrOrders: IOrder | IOrder[],
  customerEmail: string,
) {
  const stripe = getStripeClient();
  if (!stripe) {
    throw new Error(
      'Stripe is not configured on the server. Set STRIPE_SECRET_KEY in server/.env.',
    );
  }

  const orders = Array.isArray(orderOrOrders) ? orderOrOrders : [orderOrOrders];
  if (orders.length === 0) {
    throw new Error('At least one order is required to create a Stripe checkout session.');
  }

  const primaryOrder = orders[0];
  const orderIds = orders.map((o) => String(o._id));
  const checkoutGroupId = primaryOrder.checkoutGroupId || '';
  const queryParams = new URLSearchParams({ orderId: String(primaryOrder._id) });
  if (checkoutGroupId && orders.length > 1) {
    queryParams.set('checkoutGroupId', checkoutGroupId);
  }

  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = orders.map((order) => ({
    price_data: {
      currency: 'usd',
      unit_amount: Math.round(order.totalAmount * 100),
      product_data: {
        name: `GreenBasket Order ${order.orderNumber}`,
        description: `${order.items.length} grocery item(s) from ${order.storeName}`,
      },
    },
    quantity: 1,
  }));

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: customerEmail,
    line_items: lineItems,
    success_url: `${env.clientUrl}/payment/success?${queryParams.toString()}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${env.clientUrl}/payment/cancel?${queryParams.toString()}`,
    metadata: {
      orderId: String(primaryOrder._id),
      orderIds: orderIds.join(','),
      checkoutGroupId,
      orderNumber: primaryOrder.orderNumber,
      customerId: String(primaryOrder.customer),
    },
  });

  // Store the session ID on every order's payment record (suffix keeps transactionId unique for multi-store orders)
  await Promise.all(
    orders.map((order, index) =>
      Payment.findOneAndUpdate(
        { order: order._id },
        {
          stripeSessionId: session.id,
          transactionId: orders.length > 1 ? `${session.id}_${index + 1}` : session.id,
          status: 'pending',
        },
      ),
    ),
  );

  return session;
}

export async function fulfillPaidOrders(
  orderIds: string[],
  stripeSessionId?: string,
  paymentIntentId?: string,
  amountReceivedCents?: number,
) {
  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
  const orders = await Order.find({ _id: { $in: uniqueIds } });
  if (orders.length === 0) return [];

  const unpaidOrders = orders.filter((o) => o.paymentStatus !== 'paid');
  if (unpaidOrders.length === 0) {
    return orders;
  }

  // Server-side total amount verification across all orders in the session
  if (typeof amountReceivedCents === 'number') {
    const expectedCents = orders.reduce((sum, o) => sum + Math.round(o.totalAmount * 100), 0);
    if (amountReceivedCents < expectedCents) {
      throw new Error(
        `Payment amount mismatch: expected ${expectedCents}, received ${amountReceivedCents}.`,
      );
    }
  }

  await Promise.all(
    orders.map(async (order, originalIndex) => {
      if (order.paymentStatus === 'paid') return;

      order.paymentStatus = 'paid';
      if (order.orderStatus === 'pending') {
        order.orderStatus = 'confirmed';
      }
      await order.save();

      const updateFields: Record<string, unknown> = {
        status: 'paid',
        paidAt: new Date(),
      };
      if (stripeSessionId) {
        updateFields.stripeSessionId = stripeSessionId;
        updateFields.transactionId =
          orders.length > 1 ? `${stripeSessionId}_${originalIndex + 1}` : stripeSessionId;
      }
      if (paymentIntentId) {
        updateFields.paymentIntentId = paymentIntentId;
      }

      await Payment.findOneAndUpdate({ order: order._id }, updateFields);

      await createNotification({
        user: order.customer,
        title: 'Payment Successful',
        message: `Payment verified for order ${order.orderNumber} ($${order.totalAmount.toFixed(2)}).`,
        type: 'payment',
        link: '/dashboard/customer?tab=orders',
      });
    }),
  );

  // Remove only the purchased products from the customer's cart after verified payment
  const purchasedProductIds = unpaidOrders.flatMap((o) => o.items.map((item) => item.product));
  if (purchasedProductIds.length > 0) {
    await Cart.findOneAndUpdate(
      { user: orders[0].customer },
      { $pull: { items: { product: { $in: purchasedProductIds } } } },
    );
  }

  return orders;
}

export async function fulfillPaidOrder(
  orderId: string,
  stripeSessionId?: string,
  paymentIntentId?: string,
  amountReceivedCents?: number,
) {
  const results = await fulfillPaidOrders(
    [orderId],
    stripeSessionId,
    paymentIntentId,
    amountReceivedCents,
  );
  return results[0] ?? null;
}

export async function markPaymentOutcomeForOrders(
  orderIds: string[],
  outcome: 'failed' | 'cancelled',
  stripeSessionId?: string,
) {
  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
  const orders = await Order.find({ _id: { $in: uniqueIds } });
  const updatedOrders: IOrder[] = [];

  for (const order of orders) {
    if (order.paymentStatus === 'paid') {
      updatedOrders.push(order);
      continue;
    }

    order.paymentStatus = 'failed';
    await order.save();

    await Payment.findOneAndUpdate(
      { order: order._id },
      {
        status: outcome,
        ...(stripeSessionId ? { stripeSessionId } : {}),
      },
    );

    updatedOrders.push(order);
  }

  return updatedOrders;
}

export async function markPaymentOutcome(
  orderId: string,
  outcome: 'failed' | 'cancelled',
  stripeSessionId?: string,
) {
  const results = await markPaymentOutcomeForOrders([orderId], outcome, stripeSessionId);
  return results[0] ?? null;
}

export async function recordWebhookEventOnce(eventId: string, type: string): Promise<boolean> {
  try {
    await WebhookEvent.create({ eventId, type });
    return true;
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 11000) {
      return false;
    }
    throw err;
  }
}

export async function releaseWebhookEvent(eventId: string): Promise<void> {
  await WebhookEvent.deleteOne({ eventId });
}
