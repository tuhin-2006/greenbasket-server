import mongoose, { Document, Schema, Types } from 'mongoose';

export type StoreStatus = 'active' | 'inactive' | 'pending';

export interface IStore extends Document {
  name: string;
  slug: string;
  manager: Types.ObjectId;
  description: string;
  address: string;
  contact: string;
  logo: string;
  status: StoreStatus;
  createdAt: Date;
  updatedAt: Date;
}

const storeSchema = new Schema<IStore>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    manager: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    description: { type: String, trim: true, default: '', maxlength: 500 },
    address: { type: String, required: true, trim: true, maxlength: 250 },
    contact: { type: String, trim: true, default: '', maxlength: 40 },
    logo: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['active', 'inactive', 'pending'],
      default: 'active',
      index: true,
    },
  },
  { timestamps: true },
);

export const Store = mongoose.model<IStore>('Store', storeSchema);
