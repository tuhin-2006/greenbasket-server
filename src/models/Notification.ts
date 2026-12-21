import mongoose, { Document, Schema, Types } from 'mongoose';

export type NotificationType = 'order' | 'payment' | 'account' | 'system';

export interface INotification extends Document {
  user: Types.ObjectId;
  title: string;
  message: string;
  type: NotificationType;
  isRead: boolean;
  link?: string;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    message: { type: String, required: true, trim: true, maxlength: 400 },
    type: { type: String, enum: ['order', 'payment', 'account', 'system'], default: 'system' },
    isRead: { type: Boolean, default: false, index: true },
    link: { type: String, trim: true, default: '' },
  },
  { timestamps: true },
);

export const Notification = mongoose.model<INotification>('Notification', notificationSchema);

export async function createNotification(payload: {
  user: Types.ObjectId | string;
  title: string;
  message: string;
  type?: NotificationType;
  link?: string;
}): Promise<void> {
  try {
    await Notification.create({
      user: payload.user,
      title: payload.title,
      message: payload.message,
      type: payload.type || 'system',
      link: payload.link || '',
    });
  } catch (err) {
    console.warn('Notification creation skipped:', err);
  }
}
