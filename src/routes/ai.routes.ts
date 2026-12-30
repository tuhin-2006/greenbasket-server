import { GoogleGenAI } from '@google/genai';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Category } from '../models/Category.js';
import { Coupon } from '../models/Coupon.js';
import { Product } from '../models/Product.js';
import { Store } from '../models/Store.js';

const router = Router();

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many AI requests. Please wait a minute and try again.',
  },
});

const chatSchema = z.object({
  message: z.string().trim().min(1, 'Please enter a message.').max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(2000),
      }),
    )
    .max(12)
    .optional(),
});

function parseAiJson(rawText: string): { reply: string; candidateIds: string[] } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) {
    return {
      reply:
        'দুঃখিত, এই মুহূর্তে উত্তর তৈরি করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন। / Sorry, I could not generate a response right now.',
      candidateIds: [],
    };
  }

  try {
    const json = JSON.parse(cleaned) as { reply?: unknown; recommendedProductIds?: unknown };
    const reply =
      typeof json.reply === 'string' && json.reply.trim() ? json.reply.trim() : cleaned;
    const candidateIds = Array.isArray(json.recommendedProductIds)
      ? json.recommendedProductIds.filter((id): id is string => typeof id === 'string')
      : [];
    return { reply, candidateIds };
  } catch {
    // Attempt extracting JSON object if surrounded by extra text
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        const json = JSON.parse(cleaned.slice(start, end + 1)) as {
          reply?: unknown;
          recommendedProductIds?: unknown;
        };
        if (typeof json.reply === 'string' && json.reply.trim()) {
          return {
            reply: json.reply.trim(),
            candidateIds: Array.isArray(json.recommendedProductIds)
              ? json.recommendedProductIds.filter((id): id is string => typeof id === 'string')
              : [],
          };
        }
      } catch {
        // Fall through to returning plain text reply
      }
    }
    return { reply: cleaned, candidateIds: [] };
  }
}

router.post('/chat', aiLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = chatSchema.parse(req.body);

    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey || apiKey === 'your_google_gemini_api_key') {
      res.status(503).json({
        success: false,
        message: 'Google Gemini API key is not configured yet. Add GEMINI_API_KEY to server/.env.',
      });
      return;
    }

    // Fetch live marketplace context in parallel from MongoDB
    const [allProducts, stores, categories, activeCoupons] = await Promise.all([
      Product.find()
        .select(
          'name categoryName unit price discountPrice storeName stock isAvailable averageRating reviewCount',
        )
        .limit(100),
      Store.find({ status: 'active' }).select('name address contact').limit(30),
      Category.find({ isActive: true }).select('name').limit(30),
      Coupon.find({
        isActive: true,
        expiresAt: { $gt: new Date() },
      })
        .select(
          'code description discountType discountValue minOrderAmount maxDiscountAmount expiresAt usageLimit usedCount',
        )
        .limit(20),
    ]);

    const availableProducts = allProducts.filter((p) => p.isAvailable && p.stock > 0);
    const unavailableProducts = allProducts.filter((p) => !p.isAvailable || p.stock <= 0);

    const availableSummary = availableProducts.length
      ? availableProducts
          .map((p) => {
            const effective =
              typeof p.discountPrice === 'number' && p.discountPrice > 0 && p.discountPrice < p.price
                ? p.discountPrice
                : p.price;
            const discountNote =
              effective < p.price ? ` (was $${p.price.toFixed(2)})` : '';
            const ratingNote =
              (p.reviewCount ?? 0) > 0 ? ` | Rating=${(p.averageRating ?? 0).toFixed(1)}/5` : '';
            return `ID=${p._id} | ${p.name} | Cat=${p.categoryName} | Unit=${p.unit} | Price=$${effective.toFixed(2)}${discountNote} | Stock=${p.stock} | Store=${p.storeName}${ratingNote}`;
          })
          .join('\n')
      : 'None currently in stock.';

    const unavailableSummary = unavailableProducts.length
      ? unavailableProducts.map((p) => `${p.name} (${p.categoryName})`).join(', ')
      : 'None.';

    const storesSummary = stores.length
      ? stores.map((s) => `${s.name} — ${s.address}${s.contact ? ` (${s.contact})` : ''}`).join('\n')
      : 'None.';

    const categoriesSummary = categories.length
      ? categories.map((c) => c.name).join(', ')
      : 'None.';

    const usableCoupons = activeCoupons.filter(
      (c) => c.usageLimit === null || c.usedCount < c.usageLimit,
    );
    const couponsSummary = usableCoupons.length
      ? usableCoupons
          .map((c) => {
            const disc =
              c.discountType === 'percentage'
                ? `${c.discountValue}% off${c.maxDiscountAmount ? ` (max $${c.maxDiscountAmount})` : ''}`
                : `$${c.discountValue.toFixed(2)} off`;
            return `${c.code}: ${disc}, min order $${c.minOrderAmount.toFixed(2)}, expires ${c.expiresAt.toISOString().slice(0, 10)}${c.description ? ` — ${c.description}` : ''}`;
          })
          .join('\n')
      : 'No active coupon codes right now.';

    const historyText = (parsed.history || [])
      .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.text}`)
      .join('\n');

    const systemInstruction = [
      'You are GreenBasket AI — a smart, friendly, knowledgeable assistant for the GreenBasket grocery marketplace.',
      '',
      'LANGUAGE RULES (CRITICAL):',
      '- You fluently understand Bangla (বাংলা), Banglish (Bengali written in English/Latin letters, including informal spelling/typos like "ki ki ache", "dam koto", "taka", "kinbo", "order korbo", "cupon", "sobji", "fol", "dim", "dudh", "murgi", "bazar", "kivabe", "sosta", "valo", "ache naki"), and English.',
      '- ALWAYS reply in the SAME language and script the user used:',
      '  * Bangla script input -> reply in natural, clear, friendly Bangla (বাংলা).',
      '  * Banglish input -> reply in natural, easy-to-read Banglish (Bengali in English letters).',
      '  * English input -> reply in clear, friendly English.',
      '  * If the user explicitly asks for a language (e.g. "banglay bolo", "banglish e bolo", "answer in English"), strictly follow that request.',
      '',
      'HOW TO ANSWER ANY QUESTION:',
      '- You can answer ANY question helpfully and naturally: grocery shopping, budget plans (do exact math using real prices), recipes & cooking steps, nutrition & storage tips, GreenBasket platform help (login, cart, wishlist, coupons, multi-store checkout, Stripe/COD, delivery, tracking, cancelling, Store Manager/Admin roles), AND general everyday/knowledge questions.',
      '- Never refuse a reasonable question just because it is not about groceries. Answer it clearly, accurately, and politely.',
      '- Use short paragraphs or bullet points so replies are crisp, easy to scan, and complete.',
      '',
      'GREENBASKET PRODUCT & STORE GROUNDING RULES:',
      '- When mentioning GreenBasket products, prices, discounts, stock, stores, categories, or coupons, ONLY use exact facts from the LIVE_DATA below.',
      '- NEVER invent fake product IDs, prices, store names, stock counts, or coupon codes.',
      '- Include exact product IDs from AVAILABLE_CATALOGUE inside "recommendedProductIds" ONLY when recommending/referencing specific in-stock products (up to 4 most relevant IDs).',
      '- For general/non-product questions (or when no product fits), set "recommendedProductIds": [].',
      '- If a user asks about an out-of-stock item, mention it clearly and suggest an in-stock alternative if available.',
      '',
      'GREENBASKET PLATFORM FACTS:',
      '- Users must sign in / register before adding items to Cart, saving to Wishlist, viewing Product Details, or placing orders.',
      '- Delivery charge is $2.50 per store; FREE delivery for orders of $40.00+ from the same store.',
      '- Payment methods: Stripe (card/online) and Cash on Delivery (COD).',
      '- Multi-store checkout automatically splits items into separate store-specific orders with one payment.',
      '- Customers can cancel orders while status is "pending" or "confirmed" from Customer Dashboard -> My Orders.',
      '- Roles: Customer (shop/order/review), Store Manager (manage own store products & orders after Admin approval), Admin (approve managers, manage all stores, users, categories, products, coupons, orders & transactions).',
      '',
      'OUTPUT FORMAT (STRICT):',
      'Respond ONLY with a valid JSON object matching this exact schema (no markdown fences):',
      '{"reply": "string", "recommendedProductIds": ["exact_id_from_catalogue"]}',
    ].join('\n');

    const prompt = [
      'LIVE_DATA:',
      '',
      'AVAILABLE_CATALOGUE:',
      availableSummary,
      '',
      `OUT_OF_STOCK_ITEMS: ${unavailableSummary}`,
      '',
      `ACTIVE_CATEGORIES: ${categoriesSummary}`,
      '',
      'ACTIVE_STORES:',
      storesSummary,
      '',
      'ACTIVE_COUPONS:',
      couponsSummary,
      historyText ? `\nRECENT_CONVERSATION:\n${historyText}` : '',
      `\nUSER_MESSAGE: ${parsed.message}`,
    ].join('\n');

    const ai = new GoogleGenAI({ apiKey });
    const configuredModel = process.env.GEMINI_MODEL?.trim();
    const candidateModels = Array.from(
      new Set(
        [
          configuredModel,
          'gemini-3.5-flash-lite',
          'gemini-2.5-flash',
          'gemini-2.5-flash-lite',
        ].filter((m): m is string => Boolean(m)),
      ),
    );

    let rawText = '';
    let lastError: unknown = null;

    for (const model of candidateModels) {
      try {
        const result = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            temperature: 0.7,
            maxOutputTokens: 1024,
          },
        });
        if (result.text && result.text.trim()) {
          rawText = result.text;
          lastError = null;
          break;
        }
      } catch (err) {
        lastError = err;
        console.error(`Gemini model "${model}" failed:`, err instanceof Error ? err.message : err);
      }
    }

    if (!rawText && lastError) {
      const errMsg = lastError instanceof Error ? lastError.message : '';
      res.status(502).json({
        success: false,
        message: /quota|429|RESOURCE_EXHAUSTED/i.test(errMsg)
          ? 'AI quota temporarily busy. Please try again in a few seconds.'
          : /API_KEY|401|403|invalid/i.test(errMsg)
            ? 'Gemini API key is invalid or unauthorized on the server.'
            : 'AI service is temporarily unavailable. Please try again shortly.',
      });
      return;
    }

    const { reply, candidateIds } = parseAiJson(rawText);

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
