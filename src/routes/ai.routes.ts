import { GoogleGenAI } from '@google/genai';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { Product } from '../models/Product.js';

const router = Router();

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  message: { success: false, message: 'Too many AI requests. Please wait a minute and try again.' },
});

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Message cannot be empty.').max(1000),
});

router.post('/chat', aiLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'your_google_gemini_api_key') {
      res.status(503).json({
        success: false,
        message: 'Google Gemini API key is not configured yet. Add GEMINI_API_KEY to server/.env.',
      });
      return;
    }

    const parsed = chatSchema.parse(req.body);
    const catalogProducts = await Product.find({ isAvailable: true, stock: { $gt: 0 } })
      .select('name categoryName unit price discountPrice storeName')
      .limit(40);

    const catalogSummary =
      catalogProducts.length > 0
        ? catalogProducts
            .map(
              (p) =>
                `- ${p.name} (${p.categoryName}, ${p.unit}, $${p.discountPrice ?? p.price}, store: ${p.storeName})`,
            )
            .join('\n')
        : 'The catalog currently has no products loaded yet.';

    const systemPrompt = [
      'You are GreenBasket AI, a helpful, concise grocery shopping assistant for GreenBasket marketplace.',
      'Help customers with grocery questions, meal-based shopping lists, weekly budgets, unit conversions, and alternative suggestions.',
      'Prioritize recommending products from the available GreenBasket catalogue below when relevant.',
      'Never invent fake prices or pretend out-of-stock items are available.',
      '',
      'Available GreenBasket Catalogue:',
      catalogSummary,
    ].join('\n');

    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';

    const response = await ai.models.generateContent({
      model,
      contents: `${systemPrompt}\n\nCustomer question: ${parsed.message}`,
    });

    res.json({
      success: true,
      reply: response.text || 'I could not generate a response right now. Please try again.',
      suggestedProducts: catalogProducts.slice(0, 4).map((p) => ({
        _id: String(p._id),
        name: p.name,
        category: p.categoryName,
        unit: p.unit,
        price: p.discountPrice ?? p.price,
        storeName: p.storeName,
      })),
    });
  } catch (error) {
    next(error);
  }
});

export default router;
