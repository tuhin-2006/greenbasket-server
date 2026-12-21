import mongoose from 'mongoose';
import { env } from './env.js';

export async function connectDatabase(): Promise<boolean> {
  if (!env.mongoUri || env.mongoUri.includes('<username>')) {
    console.warn('MONGODB_URI is not configured yet — running without database connection.');
    return false;
  }

  try {
    await mongoose.connect(env.mongoUri);
    console.log('Connected to MongoDB');
    return true;
  } catch (error) {
    console.error('MongoDB connection error:', error);
    return false;
  }
}
