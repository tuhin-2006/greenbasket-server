# GreenBasket — Server

Production-ready REST API for **GreenBasket — Smart Grocery Marketplace & Delivery System**, built with Node.js, Express 5, TypeScript, and MongoDB Atlas (Mongoose).

## Project Links

- **Live API URL:** [https://server-taupe-theta-15.vercel.app](https://server-taupe-theta-15.vercel.app)
- **Live Health Check:** [https://server-taupe-theta-15.vercel.app/api/health](https://server-taupe-theta-15.vercel.app/api/health)
- **Server Repository:** [https://github.com/tuhin-2006/greenbasket-server](https://github.com/tuhin-2006/greenbasket-server)
- **Client Repository:** [https://github.com/tuhin-2006/greenbasket-client](https://github.com/tuhin-2006/greenbasket-client)

## Key Features

- **Authentication & Authorization:** JWT access (`15m`) & refresh (`7d`) HTTP-only cookies with rotation, SHA-256 token hashing, `bcrypt` password hashing, Google OAuth token verification, Forgot/Reset password flow, and strict RBAC (`customer`, `manager`, `admin`). Public Admin registration is blocked; Store Managers start `pending` until Admin approval.
- **Database Models (Mongoose):** `User`, `Store`, `Category`, `Product`, `Cart`, `Address`, `Order`, `Payment`, `Coupon`, `Review`, `Wishlist`, `NewsletterSubscriber`, `Session`, `WebhookEvent`, and `Notification`.
- **Advanced Catalog & Store Scoping:** Search, category/store/price/discount/stock filters, sorting, and server-side pagination. Store Managers can update their own store info (`PATCH /api/stores/my`) and mutate only products/orders belonging to their assigned store.
- **Multi-Store Orders & Stripe Test Mode:** Server recalculates every price/discount/delivery total from MongoDB, reserves stock and coupon usage atomically, splits multi-store checkouts into store-specific orders (`checkoutGroupId`), guards against duplicate checkouts (`idempotencyKey`), and verifies Stripe Checkout webhooks using raw-body signature verification + atomic `WebhookEvent` deduplication.
- **Wishlist, Coupons & Verified Reviews:** Dedicated wishlist toggle API, Admin coupon CRUD with server-side validation, and verified-purchase product reviews with average rating aggregation.
- **MongoDB Aggregation Analytics:** Powers Admin, Store Manager, and Customer dashboard overviews and charts.
- **Google Gemini AI Assistant:** Catalogue-grounded `/api/ai/chat` endpoint validating every recommended product ID against MongoDB.
- **Cloudinary Media Uploads:** Server-side `/api/uploads/image` restricted to JPEG/PNG/WebP up to 5MB.
- **Newsletter & Notifications:** MongoDB-backed `/api/newsletter` subscriptions, notification triggers, Helmet, CORS (`credentials: true`), Express Rate Limit, Zod v4 validation, and centralized error handling.

## Technologies & npm Packages

- **Core Runtime:** `express`, `mongoose`, `dotenv`, `cors`, `cookie-parser`
- **Auth & Security:** `bcrypt`, `jsonwebtoken`, `helmet`, `express-rate-limit`, `zod`
- **Integrations:** `stripe`, `@google/genai`, `cloudinary`
- **Tooling & Dev:** `typescript`, `tsx`, `eslint`, `typescript-eslint`, `prettier`, `globals`

## API Documentation

See full endpoint reference in [API_DOCS.md](./API_DOCS.md).

Route groups mounted in `src/app.ts`:
`/api/health`, `/api/auth`, `/api/users`, `/api/stores`, `/api/categories` (incl. admin `/all`), `/api/products`, `/api/cart`, `/api/orders`, `/api/payments` (incl. raw `/webhook`), `/api/admin`, `/api/manager`, `/api/customer`, `/api/ai`, `/api/uploads`, `/api/notifications`, `/api/wishlist`, `/api/coupons`, `/api/reviews`, `/api/newsletter`.

## Installation & Local Development

```bash
git clone https://github.com/tuhin-2006/greenbasket-server.git
cd greenbasket-server
npm install
cp .env.example .env
npm run dev
```

Runs at `http://localhost:5000`. Health check: `GET http://localhost:5000/api/health`.

## Admin Setup & Seed Script

Set `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` (and optionally `SEED_MANAGER_EMAIL`, `SEED_MANAGER_PASSWORD`) in `server/.env`, then run:

```bash
npm run seed
```

The seed script is idempotent and **never overwrites an existing Admin account**.

## Environment Variables (`server/.env`)

- **Core:** `PORT`, `NODE_ENV`, `CLIENT_URL`, `MONGODB_URI`
- **Auth:** `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`
- **Google OAuth:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- **Stripe (Test Mode):** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- **Google Gemini AI:** `GEMINI_API_KEY`, `GEMINI_MODEL`
- **Cloudinary:** `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **Seed:** `SEED_ADMIN_NAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_MANAGER_EMAIL`, `SEED_MANAGER_PASSWORD`

## Deployment (Render / Vercel)

- **`render.yaml`** is included for Render Web Service deployment (`npm install && npm run build`, start `npm start`, health check `/api/health`).
- **`vercel.json`** is also included for Vercel Node deployment.
- Remember to set `CLIENT_URL` to your deployed Vercel origin and configure Stripe's webhook URL to `<LIVE_SERVER_URL>/api/payments/webhook`.
