import mongoose, { Document, Schema, Types } from 'mongoose';

export interface IAddress extends Document {
  user: Types.ObjectId;
  fullName: string;
  phone: string;
  streetAddress: string;
  city: string;
  notes?: string;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const addressSchema = new Schema<IAddress>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    fullName: { type: String, required: true, trim: true, maxlength: 80 },
    phone: { type: String, required: true, trim: true, maxlength: 25 },
    streetAddress: { type: String, required: true, trim: true, maxlength: 300 },
    city: { type: String, required: true, trim: true, default: 'Dhaka' },
    notes: { type: String, trim: true, default: '', maxlength: 300 },
    isDefault: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export const Address = mongoose.model<IAddress>('Address', addressSchema);
