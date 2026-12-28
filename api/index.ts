import type { Request, Response } from 'express';
import app from '../dist/app.js';
import { connectDatabase } from '../dist/config/db.js';

let dbPromise: Promise<boolean> | null = null;

export default async function handler(req: Request, res: Response) {
  if (!dbPromise) {
    dbPromise = connectDatabase().then((connected) => {
      if (!connected) dbPromise = null;
      return connected;
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  await dbPromise;
  return app(req, res);
}
