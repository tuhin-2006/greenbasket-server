# GreenBasket REST API Documentation

Base URL (Local): `http://localhost:5000/api`

All protected routes accept HTTP-only cookies (`gb_access_token`) or `Authorization: Bearer <token>`.

---

## Health
- `GET /health` — Server status check.

## Auth (`/api/auth`)
- `POST /auth/register` — Register `customer` (active) or `manager` (pending Admin approval). Admin registration is forbidden.
- `POST /auth/login` — Authenticate with email/password; sets HTTP-only access & refresh cookies.
- `POST /auth/google` — Verify Google ID token (requires `GOOGLE_CLIENT_ID`); never grants privileged roles.
- `POST /auth/refresh` — Rotate access & refresh cookies.
- `POST /auth/logout` — Revoke refresh token and clear cookies.
- `GET /auth/me` — _(Auth)_ Return current user profile.
- `POST /auth/forgot-password` — Prepare 30-min reset token.
- `POST /auth/reset-password` — Reset password using valid token hash.

## Users (`/api/users`) — _(Auth)_
- `PATCH /users/profile` — Update own name or avatar URL (cannot change role/status).
- `GET /users/addresses` — List saved delivery addresses.
- `POST /users/addresses` — Add delivery address.
- `DELETE /users/addresses/:id` — Remove own address.

## Categories (`/api/categories`)
- `GET /categories` — Public list of active grocery categories.
- `POST /categories` — _(Admin)_ Create category.
- `PATCH /categories/:id` — _(Admin)_ Update category.
- `DELETE /categories/:id` — _(Admin)_ Delete category.

## Stores (`/api/stores`)
- `GET /stores?limit=20` — Public active stores with aggregated `productCount`.
- `GET /stores/:id` — Store details and available products.
- `POST /stores` — _(Manager/Admin)_ Create store owned by current manager.

## Products (`/api/products`)
- `GET /products` — Search, filter, sort, and paginate:
  - Query params: `search`, `category`, `store`, `minPrice`, `maxPrice`, `hasDiscount=true`, `inStock=true`, `featured=true`, `sort` (`relevance` | `newest` | `price_asc` | `price_desc`), `page`, `limit`.
- `GET /products/:id` — Single product details with store info.
- `POST /products` — _(Manager/Admin)_ Create product scoped strictly to manager's assigned store.
- `PATCH /products/:id` — _(Manager/Admin)_ Update product (ownership enforced for managers).
- `DELETE /products/:id` — _(Manager/Admin)_ Delete product (ownership enforced for managers).

## Cart (`/api/cart`) — _(Auth)_
- `GET /cart` — Populated cart with server-computed prices and subtotal.
- `POST /cart/items` — Add item (stock checked).
- `PATCH /cart/items/:productId` — Update quantity (0 removes item; stock checked).
- `DELETE /cart/items/:productId` — Remove item.
- `DELETE /cart` — Clear cart.

## Orders (`/api/orders`) — _(Auth)_
- `POST /orders` — Place order (server strictly recalculates subtotal, discount, delivery charge, and total from MongoDB `Product` docs; decrements stock; creates initial `Payment` record).
- `GET /orders/my` — Customer order history.
- `PATCH /orders/:id/cancel` — Cancel own non-delivered order and restore stock.
- `PATCH /orders/:id/status` — _(Manager/Admin)_ Update status (`pending`, `confirmed`, `processing`, `ready_for_delivery`, `out_for_delivery`, `delivered`, `cancelled`).

## Payments (`/api/payments`) — _(Auth)_
- `POST /payments/create-checkout-session` — Create Stripe Checkout session.
- `POST /payments/verify` — Verify payment outcome (`success`, `fail`, `cancel`), update order & transaction status, and clear cart on success.

## Admin Analytics (`/api/admin`) — _(Admin)_
- `GET /admin/overview` — MongoDB aggregation metrics + monthly revenue series.
- `GET /admin/managers` — List all Store Managers.
- `PATCH /admin/managers/:id/status` — Approve, activate, or suspend manager (`active` | `suspended` | `pending`).
- `GET /admin/transactions?status=paid` — View/filter payment transactions.

## Store Manager (`/api/manager`) — _(Manager/Admin)_
- `GET /manager/overview` — Store-scoped MongoDB aggregation metrics.
- `GET /manager/products` — Products belonging to assigned store.
- `GET /manager/orders` — Incoming orders for assigned store.

## Customer (`/api/customer`) — _(Auth)_
- `GET /customer/overview` — Order counts, total spent, and recent orders via MongoDB aggregation.

## AI Assistant (`/api/ai`)
- `POST /api/ai/chat` — Catalogue-aware Google Gemini grocery assistant (rate-limited; requires `GEMINI_API_KEY`).
