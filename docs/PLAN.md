# Implementation plan

## What the audit found
- **Repo** `MarcDev357/flocrystals`: one commit, a one-line README. Nothing to preserve or migrate.
- **Mockup**: a bundle of three designs (desktop home, desktop product page, phone home), two fonts (Shrikhand, DM Sans, both OFL) and
  18 photos of Flo's own table. It contains **no prices, sizes, scent text, phone, email, market dates, story, shipping rates or policies**: all are `[BRACKETED]`.
  Photos are only 548 px wide, so originals are needed before launch.
- **House stack** (portal, Midway orders): plain Node 20, server-rendered, SQLite (`better-sqlite3`) with numbered migrations, systemd, nginx, services on 127.0.0.1.
- **House CI/CD** (DNA, Foxtail, Blend): push to `main` → tests + Lighthouse gate → tarball over a forced-command SSH key → root `apply.sh`.

## Decisions
| Area | Choice | Why |
|---|---|---|
| App | One Node service, server-rendered HTML, small progressive JS | House stack; crawlable; works without JS |
| Data | SQLite in WAL mode, `BEGIN IMMEDIATE` for stock | One server, one shop; writes are serialized, so the last unit cannot be sold twice |
| Photos | `DATA_DIR/media`, re-encoded with `sharp` | Outside releases; strips location data; blocks disguised uploads |
| Payments | Provider layer: Stripe, Square, and a sandbox-only "practice" provider | Hosted payment pages, so card data never reaches us |
| Truth about payment | A verified webhook or return visit only triggers a look-up; the provider's API answer decides | A redirect can never mark an order paid |
| Email | Queue table with unique keys, retries, and a sandbox allowlist | No duplicates, nothing lost |

## Phases
1. Database, settings, auth, stock engine  2. Storefront  3. Back office and setup wizard  4. Payments, webhooks, email
5. Tests (races, late payment, duplicate webhooks, refunds)  6. Accessibility and responsive checks  7. Docs, PR, staging deploy

Missing business decisions are tracked in [CLIENT-DECISIONS.md](CLIENT-DECISIONS.md), never invented.
