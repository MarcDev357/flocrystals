# Wonderflo Crystals & Oils

The online store and back office for Wonderflo Crystals & Oils: one Node 20 service, server-rendered pages, SQLite, photos on disk.

```bash
npm ci
```
```bash
npm test
```
```bash
node scripts/ci-server.js
```
The last command starts a throwaway store with sample products at http://localhost:8805.

| Read | For |
|---|---|
| [docs/PLAN.md](docs/PLAN.md) | What was found and decided |
| [docs/CLIENT-DECISIONS.md](docs/CLIENT-DECISIONS.md) | What is still needed from Flo and Veteran Web Works |
| [docs/DEPLOY.md](docs/DEPLOY.md) | Settings, deploy, roll back, back up, restore |
| [docs/PAYMENTS.md](docs/PAYMENTS.md) | Connecting Square and Stripe |
| [docs/OWNER-GUIDE.md](docs/OWNER-GUIDE.md) | How Flo runs the store |

Code map: `src/orders.js` (orders, payments, refunds), `src/stock.js` (every stock change), `src/payments/` (Stripe, Square, practice), `src/routes/` and `src/views/` (pages), `migrations/` (numbered; only ever add).
