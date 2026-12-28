import { GoogleGenAI } from '@google/genai';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Product } from '../models/Product.js';

const router = Router();

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many AI requests. Please wait a minute and try again.',
  },
});

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Please enter a grocery question.').max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(1000),
      }),
    )
    .max(8)
    .optional(),
});

router.post('/chat', aiLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = chatSchema.parse(req.body);

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey || apiKey === 'your_google_gemini_api_key') {
      res.status(503).json({
        success: false,
        message: 'Google Gemini API key is not configured yet. Add GEMINI_API_KEY to server/.env.',
      });
      return;
    }

    // Fetch real catalogue context from MongoDB
    const allProducts = await Product.find()
      .select('name categoryName unit price discountPrice storeName stock isAvailable images')
      .limit(50);

    const availableProducts = allProducts.filter((p) => p.isAvailable && p.stock > 0);
    const unavailableProducts = allProducts.filter((p) => !p.isAvailable || p.stock <= 0);

    const availableSummary = availableProducts.length
      ? availableProducts
          .map(
            (p) =>
              `ID=${p._id} | ${p.name} | Cat=${p.categoryName} | Unit=${p.unit} | Price=$${(p.discountPrice ?? p.price).toFixed(2)} | Stock=${p.stock} | Store=${p.storeName}`,
          )
          .join('\n')
      : 'None currently in stock.';

    const unavailableSummary = unavailableProducts.length
      ? unavailableProducts.map((p) => `${p.name} (${p.categoryName})`).join(', ')
      : 'None.';

    const historyText = (parsed.history || [])
      .map((h) => `${h.role === 'user' ? 'Customer' : 'Assistant'}: ${h.text}`)
      .join('\n');

    const prompt = [
      'You are GreenBasket AI, a helpful, concise, budget-aware grocery shopping assistant.',
      'Rules:',
      '1. Only recommend catalogue products using exact IDs from AVAILABLE_CATALOGUE below.',
      '2. NEVER invent product names, prices, store names, or stock availability.',
      '3. If a customer asks about an unavailable item, suggest an available alternative from AVAILABLE_CATALOGUE.',
      '4. Clearly distinguish general grocery/meal suggestions from actual available catalogue products.',
      '5. Respond ONLY in valid JSON with this exact shape: {"reply": "string", "recommendedProductIds": ["id1", "id2"]}.',
      '',
      'AVAILABLE_CATALOGUE:',
      availableSummary,
      '',
      `OUT_OF_STOCK_ITEMS: ${unavailableSummary}`,
      historyText ? `\nRECENT_CONVERSATION:\n${historyText}` : '',
      `\nCUSTOMER_QUESTION: ${parsed.message}`,
    ].join('\n');

    const ai = new GoogleGenAI({ apiKey });
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

    const result = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
      },
    });

    const rawText = result.text || '';
    let reply = 'I could not generate a response right now. Please try again.';
    let candidateIds: string[] = [];

    try {
      const json = JSON.parse(rawText) as { reply?: string; recommendedProductIds?: unknown };
      if (typeof json.reply === 'string' && json.reply.trim()) {
        reply = json.reply.trim();
      }
      if (Array.isArray(json.recommendedProductIds)) {
        candidateIds = json.recommendedProductIds.filter(
          (id): id is string => typeof id === 'string',
        );
      }
    } catch {
      if (rawText.trim()) reply = rawText.trim();
    }

    // Validate EVERY recommended product ID strictly against MongoDB
    const validObjectIds = candidateIds
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .slice(0, 4);

    const verifiedDocs =
      validObjectIds.length > 0 ? await Product.find({ _id: { $in: validObjectIds } }) : [];

    const recommendedProducts = verifiedDocs.map((p) => ({
      _id: String(p._id),
      name: p.name,
      category: p.categoryName,
      unit: p.unit,
      price: p.price,
      discountPrice: p.discountPrice ?? null,
      storeName: p.storeName,
      stock: p.stock,
      isAvailable: p.isAvailable && p.stock > 0,
      image: p.images[0] || '',
    }));

    res.json({
      success: true,
      reply,
      recommendedProducts,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
