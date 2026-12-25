-- People and sign-in
CREATE TABLE users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','support')),
  password_hash TEXT, status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','disabled')),
  failed_logins INTEGER NOT NULL DEFAULT 0, locked_until INTEGER, created_at INTEGER NOT NULL, last_login_at INTEGER);
CREATE TABLE user_tokens (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('invite','reset')), expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, fresh_at INTEGER NOT NULL);

-- Settings (live at once) and storefront content (draft, then published)
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE content (key TEXT PRIMARY KEY, draft TEXT, published TEXT, updated_at INTEGER NOT NULL);

-- Photos
CREATE TABLE media (
  id INTEGER PRIMARY KEY, file_key TEXT NOT NULL UNIQUE, original_name TEXT NOT NULL DEFAULT '', alt TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL, height INTEGER NOT NULL, created_at INTEGER NOT NULL);

-- Catalog
CREATE TABLE product_types (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, fields TEXT NOT NULL DEFAULT '[]',
  care_heading TEXT NOT NULL DEFAULT 'Care', sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE categories (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', link_label TEXT NOT NULL DEFAULT '',
  image_id INTEGER REFERENCES media(id) ON DELETE SET NULL, published INTEGER NOT NULL DEFAULT 1, in_menu INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0, seo_title TEXT NOT NULL DEFAULT '', seo_description TEXT NOT NULL DEFAULT '');
CREATE TABLE collections (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  image_id INTEGER REFERENCES media(id) ON DELETE SET NULL, published INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0, seo_title TEXT NOT NULL DEFAULT '', seo_description TEXT NOT NULL DEFAULT '');
CREATE TABLE products (
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  type_id INTEGER REFERENCES product_types(id) ON DELETE SET NULL, category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  description TEXT NOT NULL DEFAULT '', care TEXT NOT NULL DEFAULT '', attributes TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  featured INTEGER NOT NULL DEFAULT 0, pickup_only INTEGER NOT NULL DEFAULT 0, is_sample INTEGER NOT NULL DEFAULT 0,
  option_name TEXT NOT NULL DEFAULT 'Size', sort INTEGER NOT NULL DEFAULT 0,
  seo_title TEXT NOT NULL DEFAULT '', seo_description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, published_at INTEGER);
CREATE INDEX products_status ON products(status, category_id);
CREATE TABLE collection_products (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, PRIMARY KEY (collection_id, product_id));
CREATE TABLE product_media (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (product_id, media_id));
CREATE TABLE slug_redirects (kind TEXT NOT NULL, old_slug TEXT NOT NULL, target_id INTEGER NOT NULL, PRIMARY KEY (kind, old_slug));

-- Every product has at least one variant. The CHECKs are the last line of defence against overselling.
CREATE TABLE variants (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '', sku TEXT UNIQUE COLLATE NOCASE, price_cents INTEGER CHECK (price_cents > 0), sale_price_cents INTEGER CHECK (sale_price_cents > 0),
  track_stock INTEGER NOT NULL DEFAULT 1, on_hand INTEGER NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  low_stock_at INTEGER, low_alerted INTEGER NOT NULL DEFAULT 0, weight_oz REAL, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  CHECK (track_stock = 0 OR reserved <= on_hand));
CREATE INDEX variants_product ON variants(product_id, sort);
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY, variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('initial','count','received','removed','online_sale','event_sale','undo_event_sale','restock')),
  delta INTEGER NOT NULL, on_hand_after INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '',
  order_id INTEGER, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, undone_by INTEGER, request_key TEXT UNIQUE, created_at INTEGER NOT NULL);
CREATE INDEX movements_variant ON stock_movements(variant_id, id);

-- Bags
CREATE TABLE carts (id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, checkout TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE cart_items (
  cart_id INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE, variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL CHECK (qty > 0), PRIMARY KEY (cart_id, variant_id));

-- Orders keep a snapshot of what was bought, so later catalog edits never change history
CREATE TABLE orders (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, token TEXT NOT NULL UNIQUE, request_key TEXT NOT NULL UNIQUE, cart_id INTEGER,
  mode TEXT NOT NULL CHECK (mode IN ('sandbox','live')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','open','completed','cancelled','expired')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','partially_refunded','refunded')),
  fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled' CHECK (fulfillment_status IN ('unfulfilled','ready','shipped','picked_up')),
  attention TEXT, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL CHECK (method IN ('pickup','ship')), method_label TEXT NOT NULL, address TEXT,
  currency TEXT NOT NULL, subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL, tax_cents INTEGER NOT NULL, tax_label TEXT NOT NULL DEFAULT '',
  total_cents INTEGER NOT NULL, carrier TEXT NOT NULL DEFAULT '', tracking TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, expires_at INTEGER, paid_at INTEGER, fulfilled_at INTEGER, closed_at INTEGER);
CREATE INDEX orders_status ON orders(status, created_at);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), variant_id INTEGER REFERENCES variants(id) ON DELETE SET NULL,
  title TEXT NOT NULL, variant_label TEXT NOT NULL DEFAULT '', sku TEXT NOT NULL DEFAULT '', unit_cents INTEGER NOT NULL, qty INTEGER NOT NULL,
  tracked INTEGER NOT NULL, restocked_qty INTEGER NOT NULL DEFAULT 0, CHECK (restocked_qty <= qty));
CREATE TABLE reservations (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  qty INTEGER NOT NULL CHECK (qty > 0), state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held','sold','released')), UNIQUE (order_id, variant_id));
CREATE INDEX reservations_held ON reservations(variant_id, state);
CREATE TABLE order_events (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), text TEXT NOT NULL, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL);

-- Money
CREATE TABLE payment_accounts (
  provider TEXT PRIMARY KEY, mode TEXT NOT NULL, account_id TEXT NOT NULL, account_name TEXT NOT NULL DEFAULT '', location_id TEXT NOT NULL DEFAULT '',
  secret TEXT, token_expires_at INTEGER, status TEXT NOT NULL DEFAULT 'connected', connected_at INTEGER NOT NULL, refreshed_at INTEGER);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), provider TEXT NOT NULL, mode TEXT NOT NULL, account_id TEXT NOT NULL DEFAULT '',
  checkout_id TEXT, provider_order_id TEXT, payment_id TEXT, url TEXT,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','open','processing','paid','closed','failed')),
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, close_attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, checked_at INTEGER);
CREATE UNIQUE INDEX payments_checkout ON payments(provider, checkout_id);
CREATE INDEX payments_payment ON payments(provider, payment_id);
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), payment_id INTEGER NOT NULL REFERENCES payments(id),
  request_key TEXT NOT NULL UNIQUE, provider_refund_id TEXT, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','pending','succeeded','failed')),
  restock TEXT NOT NULL DEFAULT '[]', restocked INTEGER NOT NULL DEFAULT 0, external INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, checked_at INTEGER);
CREATE UNIQUE INDEX refunds_provider ON refunds(provider_refund_id);
CREATE TABLE payment_events (
  id INTEGER PRIMARY KEY, provider TEXT NOT NULL, event_id TEXT NOT NULL, type TEXT NOT NULL, reference TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL, processed_at INTEGER, deliveries INTEGER NOT NULL DEFAULT 1, result TEXT NOT NULL DEFAULT '', UNIQUE (provider, event_id));

-- Email queue. dedupe_key makes a second copy of the same message impossible.
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, order_id INTEGER REFERENCES orders(id), to_addr TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','held')),
  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, sent_at INTEGER);
CREATE INDEX notifications_due ON notifications(status, next_at);

CREATE TABLE markets (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, day TEXT NOT NULL, hours TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE subscribers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, consent TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, summary TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE errors (id INTEGER PRIMARY KEY, place TEXT NOT NULL, message TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, UNIQUE (place, message));
