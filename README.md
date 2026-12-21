# GreenBasket — Server

Backend REST API for **GreenBasket — Smart Grocery Marketplace & Delivery System**, built with Node.js, Express, TypeScript, and MongoDB.

## Links

- **Live API URL:** _TBD (will be updated after deployment)_
- **Frontend Client Repo:** [tuhin-2006/greenbasket-client](https://github.com/tuhin-2006/greenbasket-client)

## Purpose

Provides secure, role-based API services for GreenBasket — handling authentication, stores, grocery products, inventory, shopping carts, orders, payment transactions, MongoDB aggregation analytics, media uploads, and an AI-powered grocery shopping assistant.

## Key Features (Planned)

- **Authentication & Authorization:** JWT-based auth (with bcrypt password hashing) and strict role-based guards (`customer`, `manager`, `admin`).
- **Store & Product Management:** CRUD operations, store-scoped manager access, advanced search, category filtering, and pagination.
- **Cart, Orders & Status Workflow:** Quantity management, subtotal/discount/delivery calculation, order tracking (`pending` → `confirm` → `Ready for Delivery` → `Out for Delivery` → `delivered` / `cancel`).
- **Payments & Transactions:** Stripe Checkout integration and Cash on Delivery with transaction logging and status filtering.
- **Analytics:** MongoDB aggregation pipelines powering dynamic Admin, Store Manager, and Customer dashboard statistics.
- **AI Grocery Assistant:** Google Gemini API endpoint (`@google/genai`) with catalogue-aware system prompts, loading/error handling, and rate limits.
- **Media Upload & Security:** Cloudinary image upload SDK, Helmet, CORS, Cookie Parser, Express Rate Limit, and Zod request validation.

## Tech Stack & npm Packages

### Core Dependencies
- `express`, `mongoose`, `dotenv`
- `jsonwebtoken`, `bcrypt`, `zod`
- `stripe`, `@google/genai`, `cloudinary`
- `helmet`, `cors`, `cookie-parser`, `express-rate-limit`

### Development Dependencies
- `typescript`, `tsx`, `@types/*`
- `eslint`, `typescript-eslint`, `prettier`

## Local Setup

1. Clone the repository and install dependencies:
   ```bash
   git clone https://github.com/tuhin-2006/greenbasket-server.git
   cd greenbasket-server
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your credentials (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
3. Start the development server (`http://localhost:5000`):
   ```bash
   npm run dev
   ```
4. Verify health check: `GET http://localhost:5000/api/health`

## Available Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start development server with `tsx watch` on port `5000` |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run compiled production server (`dist/server.js`) |
| `npm run typecheck` | Run TypeScript type checking |
| `npm run lint` | Run ESLint |
| `npm run format` | Format source files with Prettier |

## Environment Variables

See `.env.example` for the full list:
- `PORT`, `NODE_ENV`, `CLIENT_URL`
- `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- `GEMINI_API_KEY`, `GEMINI_MODEL`
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
