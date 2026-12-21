import mongoose, { Document, Schema, Types } from 'mongoose';

export type TransactionStatus = 'pending' | 'paid' | 'failed' | 'cancelled' | 'refunded';

export interface IPayment extends Document {
  order: Types.ObjectId;
  orderNumber: string;
  customer: Types.ObjectId;
  customerName: string;
  method: 'cod' | 'stripe';
  amount: number;
  currency: string;
  transactionId: string;
  stripeSessionId?: string;
  paymentIntentId?: string;
  status: TransactionStatus;
  paidAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true, index: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customerName: { type: String, required: true },
    method: { type: String, enum: ['cod', 'stripe'], required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'USD' },
    transactionId: { type: String, required: true, unique: true, index: true },
    stripeSessionId: { type: String, sparse: true, index: true },
    paymentIntentId: { type: String, sparse: true, index: true },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'cancelled', 'refunded'],
      default: 'pending',
      index: true,
    },
    paidAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const Payment = mongoose.model<IPayment>('Payment', paymentSchema);
