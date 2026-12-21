import { v2 as cloudinary } from 'cloudinary';
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { authenticate, authorizeRoles, type AuthRequest } from '../middlewares/auth.middleware.js';

const router = Router();

const MAX_BYTES = 5 * 1024 * 1024; // 5MB
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const uploadSchema = z.object({
  image: z.string().min(1, 'Image data is required.'),
  mimeType: z.string().refine((m) => ALLOWED_MIMES.has(m), 'Only JPEG, PNG, and WebP images are allowed.'),
});

function configureCloudinary(): boolean {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (
    !cloudName ||
    !apiKey ||
    !apiSecret ||
    cloudName.includes('your_cloud_name')
  ) {
    return false;
  }
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
  return true;
}

router.post(
  '/image',
  authenticate,
  authorizeRoles('manager', 'admin'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      if (!configureCloudinary()) {
        res.status(503).json({
          success: false,
          message: 'Cloudinary credentials are not configured in server/.env yet.',
        });
        return;
      }

      const parsed = uploadSchema.parse(req.body);
      const base64Payload = parsed.image.includes(',')
        ? parsed.image.split(',')[1]
        : parsed.image;
      const byteLength = Buffer.byteLength(base64Payload, 'base64');

      if (byteLength > MAX_BYTES) {
        res.status(400).json({
          success: false,
          message: 'Image exceeds the 5MB maximum file size.',
        });
        return;
      }

      const dataUri = parsed.image.startsWith('data:')
        ? parsed.image
        : `data:${parsed.mimeType};base64,${base64Payload}`;

      const result = await cloudinary.uploader.upload(dataUri, {
        folder: 'greenbasket/products',
        resource_type: 'image',
      });

      res.status(201).json({
        success: true,
        url: result.secure_url,
        publicId: result.public_id,
      });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
