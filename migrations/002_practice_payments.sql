-- The practice payment company used only in the sandbox (src/payments/practice.js)
CREATE TABLE practice_checkouts (id TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', payment_id TEXT, return_url TEXT NOT NULL, cancel_url TEXT NOT NULL, summary TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE practice_refunds (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, payment_id TEXT NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'succeeded', reference TEXT NOT NULL DEFAULT '');
