import mongoose from 'mongoose';
import { env } from './env.js';

/**
 * Connect to MongoDB using Mongoose.
 */
export async function connectDB(uri = env.mongodbUri) {
  if (!uri || !String(uri).trim()) {
    throw new Error('MONGODB_URI is missing. Cannot start JobPilot without a MongoDB Atlas connection string.');
  }
  mongoose.set('strictQuery', true);
  // Explicitly manage indexes via ensureStorageIndexes / migrations, never autoIndex in production
  mongoose.set('autoIndex', !env.isProd);
  await mongoose.connect(uri);
  return mongoose.connection;
}

/**
 * Close the active MongoDB connection gracefully.
 */
export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
