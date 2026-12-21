import dotenv from 'dotenv';
import mongoose from 'mongoose';
import app from './app.js';

dotenv.config();

const PORT = Number(process.env.PORT) || 5000;
const MONGODB_URI = process.env.MONGODB_URI;

async function bootstrap(): Promise<void> {
  if (MONGODB_URI && !MONGODB_URI.includes('<username>')) {
    try {
      await mongoose.connect(MONGODB_URI);
      console.log('Connected to MongoDB');
    } catch (error) {
      console.error('MongoDB connection failed:', error);
    }
  } else {
    console.log('MONGODB_URI not configured yet — starting server without database connection');
  }

  app.listen(PORT, () => {
    console.log(`GreenBasket server running at http://localhost:${PORT}`);
  });
}

bootstrap();
