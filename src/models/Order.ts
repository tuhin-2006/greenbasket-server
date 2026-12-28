import mongoose, { Document, Schema, Types } from 'mongoose';

export type OrderStatus =
  | 'pending'
  | 'confirmed'
  | 'processing'
  | 'ready_for_delivery'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

export type PaymentStatus = 'unpaid' | 'paid' | 'failed' | 'refunded';
export type PaymentMethod = 'cod' | 'stripe';

export interface IOrderItem {
  product: Types.ObjectId;
  name: string;
  image: string;
  unit: string;
  store: Types.ObjectId;
  storeName: string;
  unitPrice: number;
  discountApplied: number;
  quantity: number;
  lineTotal: number;
}

export interface IOrder extends Document {
  orderNumber: string;
  checkoutGroupId?: string;
  idempotencyKey?: string;
  customer: Types.ObjectId;
  customerName: string;
  store: Types.ObjectId;
  storeName: string;
  items: IOrderItem[];
  deliveryAddress: {
    fullName: string;
    phone: string;
    streetAddress: string;
    city: string;
    notes?: string;
  };
  subtotal: number;
  discount: number;
  couponCode?: string;
  couponDiscount?: number;
  deliveryCharge: number;
  totalAmount: number;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  createdAt: Date;
  updatedAt: Date;
}

const orderItemSchema = new Schema<IOrderItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    image: { type: String, default: '' },
    unit: { type: String, required: true },
    store: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
    storeName: { type: String, required: true },
    unitPrice: { type: Number, required: true, min: 0 },
    discountApplied: { type: Number, default: 0, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    checkoutGroupId: { type: String, index: true, default: '' },
    idempotencyKey: { type: String, index: true, sparse: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customerName: { type: String, required: true },
    store: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    storeName: { type: String, required: true },
    items: { type: [orderItemSchema], required: true },
    deliveryAddress: {
      fullName: { type: String, required: true },
      phone: { type: String, required: true },
      streetAddress: { type: String, required: true },
      city: { type: String, default: 'Dhaka' },
      notes: { type: String, default: '' },
    },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    couponCode: { type: String, default: '' },
    couponDiscount: { type: Number, default: 0, min: 0 },
    deliveryCharge: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    paymentMethod: { type: String, enum: ['cod', 'stripe'], required: true },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'paid', 'failed', 'refunded'],
      default: 'unpaid',
      index: true,
    },
    orderStatus: {
      type: String,
      enum: [
        'pending',
        'confirmed',
        'processing',
        'ready_for_delivery',
        'out_for_delivery',
        'delivered',
        'cancelled',
      ],
      default: 'pending',
      index: true,
    },
  },
  { timestamps: true },
);

orderSchema.index(
  { customer: 1, idempotencyKey: 1, store: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string', $gt: '' } },
  },
);

export const Order = mongoose.model<IOrder>('Order', orderSchema);
