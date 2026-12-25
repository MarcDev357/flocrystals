// Back office routes. Every route marked { admin: true } passes the gate below first: signed in, right role,
// and for money or accounts a password typed in the last 20 minutes. Posts also need the page's own token (server.js).
'use strict';
const V = require('../views/admin');
const S = require('../views/shop');
const { SETTINGS, CONTENT, readSection } = require('../settings');
const { FIELD_LIBRARY } = require('../catalog');
const { now, token, oneLine, slugify, parseMoney, moneyInput, UserError } = require('../util');
const STEPS = ['store', 'contact', 'address', 'fulfillment', 'tax', 'policies', 'payments'].map((key) => ({ key }));
const DAY = 864e5;

function adminRoutes(r, app) {
  const { cfg, db, settings, catalog, media, mail, auth, orders, payments, stock, limit } = app;
  const sections = Object.entries(SETTINGS).filter(([, d]) => !d.hidden);
  const log = (ctx, summary, link = '') => db.prepare('INSERT INTO activity (user_id,summary,link,created_at) VALUES (?,?,?,?)').run(ctx.user.id, summary, link, now());
  const A = { admin: true }, OWNER = { admin: true, role: 'owner' }, MONEY = { admin: true, role: 'owner', fresh: true }, FORM = { admin: true, multipart: true };

  function view(ctx) {
    const s = settings.get('store'), user = ctx.user;
    return { user, csrf: ctx.session?.csrf || '', store: [s.name, s.tagline].filter(Boolean).join(' '), sandbox: cfg.sandbox, live: cfg.livePayments, base: cfg.baseUrl, asset: app.asset, media, tz: settings.get('address').timezone, flash: ctx.takeFlash(), owner: user?.role === 'owner', seesCustomers: user?.role === 'owner',
      open: user ? db.prepare("SELECT COUNT(*) n FROM orders WHERE attention IS NOT NULL OR (status='open' AND fulfillment_status IN ('unfulfilled','ready'))").get().n : 0 };
  }
  const page = (ctx, name, data = {}, status = 200) => ctx.html(V[name](view(ctx), data), status);
  const safeNext = (n) => (/^\/admin(\/[\w\-/.]*)?(\?[\w=&%-]*)?$/.test(n || '') ? n : '/admin');
  const from = (ctx) => { try { const u = new URL(ctx.req.headers.referer); return u.origin === cfg.baseUrl && u.pathname.startsWith('/admin') ? u.pathname + u.search : '/admin'; } catch { return '/admin'; } };

  app.admin = {
    gate(ctx, o) {
      auth.load(ctx);
      if (!ctx.user) { ctx.redirect(`/admin/login?next=${encodeURIComponent(ctx.method === 'GET' ? ctx.path + ctx.url.search : from(ctx))}`); return false; }
      if (o.role && ctx.user.role !== o.role) { page(ctx, 'problem', { text: 'Only the store owner can do this.', back: '/admin' }, 403); return false; }
      if (o.fresh && !auth.isFresh(ctx)) { ctx.redirect(`/admin/confirm?next=${encodeURIComponent(ctx.method === 'GET' ? ctx.path + ctx.url.search : from(ctx))}`); return false; }
      return true;
    },
    // Small button forms go back to where they were; big forms get a page, so the browser's Back button keeps what was typed.
    fail(ctx, e, text, status) {
      const multi = (ctx.req.headers['content-type'] || '').startsWith('multipart');
      if (ctx.method === 'POST' && !multi) { ctx.flash('error', text); return ctx.redirect(e.back || from(ctx)); }
      page(ctx, 'problem', { text, back: e.back || (ctx.method === 'POST' ? from(ctx) : '/admin') }, status);
    },
  };
  const found = (x, what = 'That page') => { if (!x) throw new UserError(`${what} was not found.`, 404, { back: '/admin' }); return x; };
  const go = (ctx, to, text) => { if (text) ctx.flash('ok', text); ctx.redirect(to); };

  // ---- sign in ----
  r.get('/admin/login', (ctx) => { auth.load(ctx); if (ctx.user) return ctx.redirect('/admin'); page(ctx, 'login', { next: safeNext(ctx.query.get('next')) }); });
  r.post('/admin/login', async (ctx) => {
    if (!limit(`login:${ctx.ip}`, 20, 15 * 60e3)) throw new UserError('Too many tries. Please wait 15 minutes.', 429, { back: '/admin/login' });
    const email = oneLine(ctx.body.get('email'), 254), u = await auth.login(email, ctx.body.get('password') || '');
    if (!u) { ctx.cookies.flash = Buffer.from(JSON.stringify(['error', 'That email and password do not match. After several wrong tries, wait 15 minutes or get a new password.'])).toString('base64url'); return page(ctx, 'login', { email, next: safeNext(ctx.body.get('next')) }, 401); }
    auth.start(ctx, u); ctx.redirect(safeNext(ctx.body.get('next')));
  });
  r.get('/admin/forgot', (ctx) => page(ctx, 'forgot'));
  r.post('/admin/forgot', (ctx) => { if (!limit(`forgot:${ctx.ip}`, 6, 3600e3)) throw new UserError('Too many tries. Please come back later.', 429, { back: '/admin/login' }); auth.requestReset(ctx.body.get('email')); go(ctx, '/admin/login', 'If that email has an account, a link is on its way.'); });
  r.get('/admin/activate/:token', (ctx, { token: t }) => { const u = auth.tokenUser(t); page(ctx, 'activate', { u, token: t }, u ? 200 : 410); });
  r.post('/admin/activate/:token', async (ctx, { token: t }) => {
    if (!limit(`activate:${ctx.ip}`, 20, 15 * 60e3)) throw new UserError('Too many tries. Please wait 15 minutes.', 429);
    const u = auth.tokenUser(t), bad = (error) => page(ctx, 'activate', { u, token: t, error }, 422); if (!u) return page(ctx, 'activate', {}, 410);
    const p = ctx.body.get('password') || ''; if (p !== (ctx.body.get('again') || '')) return bad('The two passwords do not match.');
    try { await auth.activate(t, p); } catch (e) { if (e instanceof UserError) return bad(e.message); throw e; }
    auth.start(ctx, u); ctx.redirect(u.kind === 'invite' && u.role === 'owner' && !settings.get('setup').last ? '/admin/setup/store' : '/admin');
  });
  r.post('/admin/logout', A, (ctx) => { auth.end(ctx); ctx.redirect('/admin/login'); });
  r.get('/admin/confirm', A, (ctx) => page(ctx, 'confirm', { next: safeNext(ctx.query.get('next')) }));
  r.post('/admin/confirm', A, async (ctx) => {
    if (!limit(`confirm:${ctx.user.id}`, 10, 15 * 60e3)) throw new UserError('Too many tries. Please wait 15 minutes.', 429);
    const next = safeNext(ctx.body.get('next')); if (await auth.confirm(ctx, ctx.body.get('password') || '')) return ctx.redirect(next); page(ctx, 'confirm', { next, error: 'That password is not right.' }, 401);
  });
  r.get('/admin/account', A, (ctx) => page(ctx, 'account'));
  r.post('/admin/account/password', A, async (ctx) => {
    if (!limit(`confirm:${ctx.user.id}`, 10, 15 * 60e3)) throw new UserError('Too many tries. Please wait 15 minutes.', 429);
    if (!(await auth.confirm(ctx, ctx.body.get('current') || ''))) throw new UserError('Your current password is not right.');
    const u = await auth.changePassword(ctx.user.id, ctx.body.get('password') || ''); auth.start(ctx, u); go(ctx, '/admin/account', 'Password changed. Other devices were signed out.');
  });
  r.get('/admin/more', A, (ctx) => page(ctx, 'more'));

  // ---- home and setup ----
  function checklist() {
    const c = settings.get('contact'), ad = settings.get('address'), f = settings.get('fulfillment'), t = settings.get('tax'), p = settings.get('policies'), pay = payments.state();
    const real = db.prepare("SELECT COUNT(*) n FROM products WHERE status='published' AND is_sample=0").get().n, one = (title, why, link, ok, optional) => ({ title, why, link, status: ok ? 'done' : optional ? 'optional' : 'todo' });
    return [
      one('Store name', 'Check your store name and the line under it.', '/admin/setup/store', settings.saved('store')),
      one('Contact details', 'How customers reach you, and where your order alerts go.', '/admin/setup/contact', c.notify_email && (c.email || c.phone)),
      one('Address and currency', 'Private unless you choose to show it.', '/admin/setup/address', ad.state && ad.zip),
      one('Pickup and shipping', 'How customers get their order.', '/admin/setup/fulfillment', f.pickup || (f.ship && (f.methods || []).length)),
      one('Sales tax', 'Whether to add tax, and your rates.', '/admin/setup/tax', !!t.mode),
      one('Store policies', 'Returns, shipping, privacy and terms.', '/admin/setup/policies', p.returns && p.shipping && p.privacy && p.terms),
      { title: 'Payments', why: pay === 'sandbox' ? 'Connected to a test account. No real money moves yet.' : pay === 'live' ? 'Customers can pay you.' : 'Connect your own Square or Stripe account.', link: '/admin/setup/payments', status: { incomplete: 'todo', sandbox: 'sandbox', live: 'live' }[pay] },
      { title: 'Email sending', why: mail.ready() ? (cfg.mailAllow ? 'Sending to approved test addresses only.' : 'Customers get their order emails.') : 'Veteran Web Works connects this for you. Until then, emails are kept here and not sent.', link: '/admin/messages', status: mail.ready() ? (cfg.mailAllow ? 'sandbox' : 'done') : 'todo' },
      one('Your first product', 'Add a real product with photos and a price.', '/admin/products', real > 0),
      one('Logo', 'Your store name is used until you add one.', '/admin/settings/store', settings.get('store').logo, true),
      one('Your story', 'A few words about you for the About page.', '/admin/content/about', settings.content('about').story, true),
      one('Market dates', 'Tell people where to find you next.', '/admin/markets', db.prepare('SELECT 1 FROM markets WHERE day>=?').get(today()), true),
    ];
  }
  app.checklist = checklist;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: settings.get('address').timezone }).format(now());
  const sales = (days) => db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total_cents-(SELECT COALESCE(SUM(amount_cents),0) FROM refunds f WHERE f.order_id=o.id AND f.status!='failed')),0) cents FROM orders o WHERE payment_status!='unpaid' AND paid_at>?").get(now() - days * DAY);
  r.get('/admin', A, (ctx) => page(ctx, 'dashboard', {
    setup: checklist(), week: sales(7), month: sales(30), attention: db.prepare('SELECT id,number,attention FROM orders WHERE attention IS NOT NULL ORDER BY id DESC LIMIT 10').all(),
    todo: db.prepare("SELECT COUNT(*) n FROM orders WHERE status='open' AND fulfillment_status IN ('unfulfilled','ready')").get().n,
    event: db.prepare("SELECT COALESCE(-SUM(delta),0) n FROM stock_movements WHERE kind='event_sale' AND undone_by IS NULL AND created_at>?").get(now() - 30 * DAY).n,
    orders: db.prepare("SELECT * FROM orders WHERE payment_status!='unpaid' ORDER BY id DESC LIMIT 5").all(),
    low: db.prepare("SELECT v.*, v.on_hand-v.reserved AS left, p.title FROM variants v JOIN products p ON p.id=v.product_id WHERE v.active=1 AND v.track_stock=1 AND p.status='published' AND v.on_hand-v.reserved<=COALESCE(v.low_stock_at,0) ORDER BY left LIMIT 8").all(),
    activity: db.prepare('SELECT a.*, u.name FROM activity a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 8').all(),
  }));
  r.get('/admin/setup', A, (ctx) => page(ctx, 'setup', { list: checklist(), last: settings.get('setup').last }));

  // Reads a section form, stores any uploaded photos, and returns the value and problems.
  async function readForm(ctx, def) {
    const out = readSection(def, ctx);
    for (const f of def.fields.filter((x) => x.type === 'image')) {
      const up = ctx.files.find((x) => x.field === `file_${f.key}`);
      if (up) { try { out.value[f.key] = (await media.add(up.data, up.name)).id; } catch (e) { if (!(e instanceof UserError)) throw e; out.errors[f.key] = e.message; } }
      else if (out.value[f.key] && !media.get(out.value[f.key])) out.value[f.key] = '';
    }
    return out;
  }
  // The address for order alerts decides who sees customer details, so only the owner can change it.
  const defFor = (ctx, key) => (key === 'contact' && ctx.user.role !== 'owner' ? { ...SETTINGS.contact, fields: SETTINGS.contact.fields.filter((f) => f.key !== 'notify_email') } : SETTINGS[key]);
  async function saveSettings(ctx, key) {
    const def = defFor(ctx, key), { value, errors } = await readForm(ctx, def);
    if (key === 'fulfillment' && value.ship && !value.methods.length && !errors.methods) errors.methods = 'Add at least one shipping choice with a price, or turn shipping off.';
    if (key === 'tax' && value.mode === 'rates' && value.pickup_rate === '' && !value.rates.length) errors.rates = 'Add at least one rate, or choose not to add tax.';
    if (!Object.keys(errors).length) { settings.set(key, def === SETTINGS[key] ? value : { ...settings.get(key), ...value }); log(ctx, `Updated settings: ${def.title}`, `/admin/settings/${key}`); }
    return { def, value, errors, ok: !Object.keys(errors).length };
  }
  const payData = () => ({ active: payments.active()?.name || '', providers: ['square', 'stripe'].map((name) => { const p = payments.get(name); return { name, label: payments.label(name), configured: p.configured(), webhook: p.webhookReady(), connected: payments.connected(name), row: payments.row(name) }; }) });
  const isStep = (k) => STEPS.some((s) => s.key === k);
  r.get('/admin/setup/:step', A, (ctx, { step }) => {
    found(isStep(step)); settings.set('setup', { ...settings.get('setup'), last: step });
    if (step === 'payments') { const a = view(ctx); return ctx.html(V.wizard(a, { step, steps: STEPS, def: { title: 'Payments' }, bodyOverride: V.paymentsBody(a, payData()) })); }
    page(ctx, 'wizard', { step, steps: STEPS, def: defFor(ctx, step), value: settings.get(step), errors: {} });
  });
  r.post('/admin/setup/:step', FORM, async (ctx, { step }) => {
    found(isStep(step) && SETTINGS[step] && step !== 'payments'); const x = await saveSettings(ctx, step);
    if (!x.ok) return page(ctx, 'wizard', { step, steps: STEPS, ...x }, 422); ctx.redirect(`/admin/setup/${STEPS[STEPS.findIndex((s) => s.key === step) + 1].key}`);
  });
  r.get('/admin/settings', A, (ctx) => page(ctx, 'settingsList', { sections: sections.map(([key, d]) => ({ key, title: d.title })), checklist: checklist() }));
  r.get('/admin/settings/:key', A, (ctx, { key }) => { found(sections.some(([k]) => k === key)); page(ctx, 'settingsForm', { key, def: defFor(ctx, key), value: settings.get(key), errors: {} }); });
  r.post('/admin/settings/:key', FORM, async (ctx, { key }) => { found(sections.some(([k]) => k === key)); const x = await saveSettings(ctx, key); if (!x.ok) return page(ctx, 'settingsForm', { key, ...x }, 422); go(ctx, `/admin/settings/${key}`, 'Saved.'); });

  // ---- payments ----
  const callback = (name) => `${cfg.baseUrl}/admin/payments/${name}/callback`, real = (name) => found(['square', 'stripe'].includes(name));
  r.get('/admin/payments', A, (ctx) => page(ctx, 'paymentsPage', payData()));
  r.post('/admin/payments/choose', MONEY, (ctx) => { const n = ctx.body.get('provider'); real(n); payments.choose(n); log(ctx, `${payments.label(n)} is now used at checkout`, '/admin/payments'); go(ctx, '/admin/payments', `${payments.label(n)} is now used at checkout.`); });
  r.get('/admin/payments/:name/start', MONEY, (ctx, { name }) => { real(name); const p = payments.get(name); if (!p.configured()) throw new UserError(`${payments.label(name)} is not available on this website yet.`, 503, { back: '/admin/payments' }); ctx.redirect(p.authorizeUrl(payments.oauthState(name, ctx.session), callback(name)), 303, { external: true }); });
  r.get('/admin/payments/:name/callback', OWNER, async (ctx, { name }) => {
    real(name); const back = { back: '/admin/payments' }, q = ctx.query;
    if (!payments.checkState(name, ctx.session, q.get('state'))) throw new UserError('That connection took too long or was started somewhere else. Please try again.', 400, back);
    if (q.get('error') || !q.get('code')) throw new UserError(`${payments.label(name)} was not connected. Nothing changed.`, 400, back);
    try { await payments.get(name).connect(q.get('code')); } catch (e) { if (e instanceof UserError) { e.back = back.back; throw e; } app.log.error(`connect-${name}`, e); throw new UserError(`${payments.label(name)} did not accept the connection. Please try again.`, 502, back); }
    if (!['square', 'stripe'].includes(payments.chosen())) payments.choose(name);
    log(ctx, `Connected ${payments.label(name)}`, '/admin/payments'); go(ctx, '/admin/payments', `${payments.label(name)} is connected.`);
  });
  r.post('/admin/payments/:name/disconnect', MONEY, async (ctx, { name }) => { real(name); await payments.disconnect(name); log(ctx, `Disconnected ${payments.label(name)}`, '/admin/payments'); go(ctx, '/admin/payments', `${payments.label(name)} is disconnected.`); });

  // ---- orders ----
  const SHOW = { todo: "(o.attention IS NOT NULL OR (o.status='open' AND o.fulfillment_status IN ('unfulfilled','ready')))", all: "o.payment_status!='unpaid'", done: "o.payment_status!='unpaid' AND o.status!='open'", unfinished: "o.status IN ('pending','expired') AND o.payment_status='unpaid'" };
  r.get('/admin/orders', A, (ctx) => {
    const show = Object.hasOwn(SHOW, ctx.query.get('show') || '') ? ctx.query.get('show') : 'todo', q = oneLine(ctx.query.get('q'), 80), pg = Math.max(1, parseInt(ctx.query.get('page'), 10) || 1), like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const cols = ctx.user.role === 'owner' ? ['number', 'name', 'email'] : ['number'], where = q ? `(${cols.map((c) => `o.${c} LIKE ? ESCAPE '\\'`).join(' OR ')})` : SHOW[show];
    const list = db.prepare(`SELECT * FROM orders o WHERE ${where} ORDER BY id DESC LIMIT 31 OFFSET ?`).all(...(q ? cols.map(() => like) : []), (pg - 1) * 30); page(ctx, 'orders', { list: list.slice(0, 30), more: list.length > 30, show, q, page: pg });
  });
  const theOrder = (id) => found(orders.byId(Number(id)), 'That order');
  r.get('/admin/orders/:id', A, (ctx, { id }) => { const o = theOrder(id), p = orders.payment(o.id); page(ctx, 'order', { o, items: orders.items(o.id), refunded: orders.refundedCents(o.id), payment: p, payLabel: p ? payments.label(p.provider) : 'Not started', refunds: db.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC').all(o.id), events: db.prepare('SELECT e.*, u.name FROM order_events e LEFT JOIN users u ON u.id=e.user_id WHERE order_id=? ORDER BY e.id DESC').all(o.id), mails: db.prepare('SELECT * FROM notifications WHERE order_id=? ORDER BY id DESC').all(o.id) }); });
  r.post('/admin/orders/:id/fulfill', A, (ctx, { id }) => { const step = ctx.body.get('step'), o = orders.fulfill(theOrder(id).id, step, { carrier: oneLine(ctx.body.get('carrier'), 40), tracking: oneLine(ctx.body.get('tracking'), 60), userId: ctx.user.id }); log(ctx, `Order ${o.number}: ${{ ready: 'ready for pickup', picked_up: 'picked up', shipped: 'shipped', tracking: 'tracking updated' }[step]}`, `/admin/orders/${o.id}`); go(ctx, `/admin/orders/${o.id}`, 'Order updated.'); });
  r.post('/admin/orders/:id/complete', A, (ctx, { id }) => { orders.complete(theOrder(id).id, ctx.user.id); go(ctx, `/admin/orders/${Number(id)}`, 'Order finished.'); });
  r.post('/admin/orders/:id/clear', OWNER, (ctx, { id }) => { const o = theOrder(id); db.prepare('UPDATE orders SET attention=NULL WHERE id=?').run(o.id); orders.note(o.id, 'Alert cleared', ctx.user.id); go(ctx, `/admin/orders/${o.id}`, 'Alert cleared.'); });
  r.post('/admin/orders/:id/end', A, async (ctx, { id }) => { const o = theOrder(id), s = o.status === 'pending' ? await orders.close(o, 'Ended by the store') : 'closed'; if (s === 'paid') return go(ctx, `/admin/orders/${o.id}`, 'The customer had just paid, so this is now a real order.'); if (s !== 'closed') throw new UserError('The payment company has not confirmed yet. Try again in a minute.', 409); go(ctx, `/admin/orders/${o.id}`, 'Checkout ended. The items are back in stock.'); });
  r.get('/admin/orders/:id/refund', MONEY, (ctx, { id }) => { const o = theOrder(id), left = o.total_cents - orders.refundedCents(o.id); if (o.payment_status === 'unpaid' || left <= 0) return ctx.redirect(`/admin/orders/${o.id}`); page(ctx, 'refund', { o, items: orders.items(o.id), left, cancel: ctx.query.get('cancel') === '1' && o.status === 'open', key: token(18) }); });
  r.post('/admin/orders/:id/refund', MONEY, async (ctx, { id }) => {
    const o = theOrder(id), b = ctx.body, amount = parseMoney(b.get('amount')), cancel = b.get('cancel') === '1', requestKey = String(b.get('key') || ''); if (requestKey.length < 16) throw new UserError('Please open the refund page again.');
    const restock = orders.items(o.id).map((i) => ({ item: i.id, qty: Number(b.get(`restock_${i.id}`) || 0) })).filter((x) => x.qty > 0);
    const s = await orders.refund(o.id, { amount, reason: oneLine(b.get('reason'), 150), restock, requestKey, userId: ctx.user.id, cancel }); log(ctx, `${cancel ? 'Cancelled and refunded' : 'Refunded'} order ${o.number}`, `/admin/orders/${o.id}`);
    go(ctx, `/admin/orders/${o.id}`, s === 'succeeded' ? 'The refund went through.' : 'The refund was sent. We will show it here when it is confirmed.');
  });

  // ---- products ----
  r.get('/admin/products', A, (ctx) => {
    const show = ['active', 'published', 'draft', 'archived'].includes(ctx.query.get('show')) ? ctx.query.get('show') : 'active', q = oneLine(ctx.query.get('q'), 80), counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM products GROUP BY status').all().map((x) => [x.status, x.n])); counts.active = (counts.published || 0) + (counts.draft || 0);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`, ids = db.prepare(`SELECT DISTINCT p.id, p.updated_at FROM products p LEFT JOIN variants v ON v.product_id=p.id WHERE ${show === 'active' ? "p.status!='archived'" : 'p.status=?'} AND (p.title LIKE ? ESCAPE '\\' OR v.sku LIKE ? ESCAPE '\\' OR ?='') ORDER BY p.updated_at DESC, p.id LIMIT 500`).all(...(show === 'active' ? [] : [show]), like, like, q);
    page(ctx, 'products', { list: ids.map((x) => catalog.byId(x.id)), show, q, counts });
  });
  const blank = () => ({ title: '', type_id: '', category_id: '', description: '', care: '', option_name: 'Size', attributes: {}, seo_title: '', seo_description: '', slug: '', variants: [{ track: '1', count: '1' }] });
  const fromDb = (p) => ({ ...p, variants: p.variants.map((v) => ({ id: v.id, label: v.label, sku: v.sku, price: moneyInput(v.price_cents), sale: moneyInput(v.sale_price_cents), track: String(v.track_stock), count: v.on_hand, expected: v.on_hand, low: v.low_stock_at ?? '', weight: v.weight_oz ?? '' })) });
  const productPage = (ctx, p, v, errors, status) => page(ctx, 'productForm', { p, v, errors, types: catalog.types(), categories: catalog.categories(true), collections: catalog.collections(true), inCollections: v.collections || (p ? db.prepare('SELECT collection_id c FROM collection_products WHERE product_id=?').all(p.id).map((x) => x.c) : []), problems: p ? catalog.problems(p) : [] }, status);
  const theProduct = (id) => found(catalog.byId(Number(id)), 'That product');
  r.get('/admin/products/new', A, (ctx) => productPage(ctx, null, blank(), {}));
  async function addPhotos(ctx, id) {
    const p = catalog.byId(id), ids = p.photos.map((m) => m.id), bad = [];
    for (const f of ctx.files.filter((x) => x.field === 'photos')) { try { ids.push((await media.add(f.data, f.name)).id); } catch (e) { if (!(e instanceof UserError)) throw e; bad.push(e.message); } }
    if (ids.length > p.photos.length) catalog.setPhotos(id, ids); return { added: ids.length - p.photos.length, bad };
  }
  async function saveProduct(ctx, p) {
    const b = ctx.body, d = Object.fromEntries(['title', 'type_id', 'category_id', 'description', 'care', 'option_name', 'seo_title', 'seo_description', 'slug'].map((k) => [k, b.get(k) || '']));
    for (const k of ['featured', 'pickup_only']) d[k] = b.get(k) === '1'; d.is_sample = cfg.sandbox ? b.get('is_sample') === '1' : !!p?.is_sample;
    d.collections = b.getAll('collections').map(Number); d.attributes = {}; for (const [k, v] of b) if (/^attr_\w{1,40}$/.test(k) && v.trim()) d.attributes[k.slice(5)] = v;
    d.variants = ctx.rows('v').filter((x) => x.id || ['label', 'price', 'sale', 'sku'].some((k) => (x[k] || '').trim()) || ctx.rows('v').length === 1);
    if (!d.variants.length) d.variants = [ctx.rows('v')[0] || { track: '1' }];
    let id; try { id = catalog.save(p?.id, d, ctx.user.id); } catch (e) { if (!e.errors) throw e; if (ctx.files.length) e.errors.photos = 'Please choose your photos again.'; return productPage(ctx, p, d, e.errors, 422); }
    const ph = await addPhotos(ctx, id), fresh = catalog.byId(id), link = `/admin/products/${id}`; log(ctx, `${p ? 'Updated' : 'Added'} ${fresh.title}`, link);
    const more = ph.bad.length ? ` ${ph.bad.join(' ')}` : '';
    if (b.get('add_option')) { ctx.flash('ok', 'Saved. Fill in the new option below.'); return ctx.redirect(`${link}?option=1`); }
    if (b.get('then') === 'publish') {
      try { catalog.setStatus(id, 'published'); log(ctx, `Put ${fresh.title} on the website`, link); return go(ctx, link, `${fresh.title} is on the website.${more}`); } catch (e) { if (!(e instanceof UserError)) throw e; ctx.flash('error', `Saved as a draft. ${e.message}${more}`); return ctx.redirect(ph.added ? `${link}/photos` : link); }
    }
    if (more) { ctx.flash('error', `Saved, but:${more}`); return ctx.redirect(link); }
    go(ctx, link, ph.added && !fresh.photos.every((m) => m.alt) ? 'Saved. Next, describe your new photos (see “Arrange, describe or remove photos”).' : 'Saved.');
  }
  r.post('/admin/products', FORM, (ctx) => saveProduct(ctx, null));
  r.get('/admin/products/:id', A, (ctx, { id }) => { const p = theProduct(id), v = fromDb(p); if (ctx.query.get('option') || !v.variants.length) v.variants.push({ track: '1' }); productPage(ctx, p, v, {}); });
  r.post('/admin/products/:id', FORM, (ctx, { id }) => saveProduct(ctx, theProduct(id)));
  r.get('/admin/products/:id/preview', A, (ctx, { id }) => { const p = theProduct(id); ctx.html(S.product(app.shopContext(ctx, { preview: true, previewBack: `/admin/products/${p.id}` }), p, { more: [], preview: true })); });
  r.post('/admin/products/:id/status', A, (ctx, { id }) => { const st = ctx.body.get('status'); found(['draft', 'published', 'archived'].includes(st)); const p = catalog.setStatus(Number(id), st), t = { draft: 'is now a draft', published: 'is on the website', archived: 'is archived' }[st]; log(ctx, `${p.title} ${t}`, `/admin/products/${p.id}`); go(ctx, `/admin/products/${p.id}`, `${p.title} ${t}.`); });
  r.post('/admin/products/:id/duplicate', A, (ctx, { id }) => { const n = catalog.duplicate(Number(id)); log(ctx, `Copied ${catalog.byId(Number(id)).title}`, `/admin/products/${n}`); go(ctx, `/admin/products/${n}`, 'Here is your copy. It is a draft with no stock yet.'); });
  r.get('/admin/products/:id/photos', A, (ctx, { id }) => page(ctx, 'productPhotos', { p: theProduct(id) }));
  r.post('/admin/products/:id/photos', A, (ctx, { id }) => {
    const p = theProduct(id), have = p.photos.map((m) => m.id); let ids = ctx.body.getAll('order').map(Number).filter((x) => have.includes(x)); ids = [...new Set([...ids, ...have])];
    for (const m of p.photos) if (ctx.body.has(`alt_${m.id}`)) db.prepare('UPDATE media SET alt=? WHERE id=?').run(oneLine(ctx.body.get(`alt_${m.id}`), 200), m.id);
    const [act, raw] = String(ctx.body.get('move') || '').split(':'), i = ids.indexOf(Number(raw));
    if (i >= 0) { const [x] = ids.splice(i, 1); if (act === 'first') ids.unshift(x); else if (act === 'up') ids.splice(Math.max(0, i - 1), 0, x); else if (act === 'down') ids.splice(i + 1, 0, x); else if (act !== 'off') ids.splice(i, 0, x); }
    if (p.status === 'published' && !ids.length) throw new UserError('A product on the website needs at least one photo. Add the new one first.', 409);
    catalog.setPhotos(p.id, ids); go(ctx, `/admin/products/${p.id}/photos`, 'Photos saved.');
  });
  r.post('/admin/products/:id/photos/add', FORM, async (ctx, { id }) => { const p = theProduct(id), x = await addPhotos(ctx, p.id); if (x.bad.length) ctx.flash('error', `${x.added ? `${x.added} added. ` : ''}${x.bad.join(' ')}`); else ctx.flash('ok', 'Photos added. Now describe each one.'); ctx.redirect(`/admin/products/${p.id}/photos`); });

  // ---- stock ----
  const words = (q) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5).map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
  const variants = (q, extra = '') => { const w = words(q); return db.prepare(`SELECT v.*, p.title, p.status, (SELECT COALESCE(-SUM(delta),0) FROM stock_movements m WHERE m.variant_id=v.id AND m.kind IN ('online_sale','event_sale','undo_event_sale','restock')) AS sold FROM variants v JOIN products p ON p.id=v.product_id WHERE v.active=1 AND p.status!='archived' ${extra} ${w.map(() => "AND (p.title || ' ' || v.label || ' ' || COALESCE(v.sku,'')) LIKE ? ESCAPE '\\'").join(' ')} ORDER BY p.title COLLATE NOCASE, v.sort LIMIT 400`).all(...w); };
  r.get('/admin/inventory', A, (ctx) => { const q = oneLine(ctx.query.get('q'), 80); page(ctx, 'inventory', { list: variants(q), q }); });
  const theVariant = (id) => found(db.prepare('SELECT v.*, p.title FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?').get(Number(id)), 'That item');
  r.get('/admin/inventory/:id', A, (ctx, { id }) => { const v = theVariant(id); page(ctx, 'history', { v, list: db.prepare('SELECT m.*, u.name, o.number FROM stock_movements m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN orders o ON o.id=m.order_id WHERE m.variant_id=? ORDER BY m.id DESC LIMIT 200').all(v.id) }); });
  r.post('/admin/inventory/:id', A, (ctx, { id }) => {
    const v = theVariant(id), b = ctx.body, count = Number(b.get('count')), low = (b.get('low') || '').trim(), back = `/admin/inventory${b.get('q') ? `?q=${encodeURIComponent(b.get('q'))}` : ''}`; if (low && !/^\d{1,5}$/.test(low)) throw new UserError('“Warn me at” must be a whole number, or empty.');
    let kind = ['count', 'received', 'removed'].includes(b.get('kind')) ? b.get('kind') : 'count'; if ((kind === 'received' && count < v.on_hand) || (kind === 'removed' && count > v.on_hand)) kind = 'count';
    orders.tx(() => { if (String(b.get('count')).trim() === '') throw new UserError('Enter a whole number, 0 or more.'); if (count !== Number(b.get('expected'))) stock.setCount(v.id, count, { userId: ctx.user.id, expected: Number(b.get('expected')), kind }); db.prepare('UPDATE variants SET low_stock_at=? WHERE id=?').run(low === '' ? null : Number(low), v.id); stock.recheck(v.id); });
    go(ctx, back, `${v.title}${v.label ? ` (${v.label})` : ''} saved.`);
  });
  function eventPage(ctx, q, hold, status) {
    const list = variants(q, 'AND v.track_stock=1 AND v.on_hand>0').map((v) => ({ ...v, photo: catalog.byId(v.product_id).photos[0] }));
    page(ctx, 'event', { list, q, hold, key: token(9), recent: db.prepare("SELECT m.*, v.label, p.title FROM stock_movements m JOIN variants v ON v.id=m.variant_id JOIN products p ON p.id=v.product_id WHERE m.kind='event_sale' AND m.undone_by IS NULL AND m.created_at>? ORDER BY m.id DESC LIMIT 8").all(now() - 12 * 3600e3) }, status);
  }
  r.get('/admin/event', A, (ctx) => eventPage(ctx, oneLine(ctx.query.get('q'), 80)));
  r.post('/admin/event', A, async (ctx) => {
    const b = ctx.body, v = theVariant(b.get('variant')), qty = Number(b.get('qty')), requestKey = String(b.get('key') || '').slice(0, 60), q = oneLine(b.get('q'), 80); if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw new UserError('Enter how many were sold.'); if (requestKey.length < 10) throw new UserError('Please reload the page and try again.');
    const meta = { userId: ctx.user.id, requestKey }, res = b.get('force') === '1' ? await orders.eventSaleOverHold(v.id, qty, meta) : orders.tx(() => stock.eventSale(v.id, qty, meta));
    if (!res.ok) { if (res.held && res.onHand >= qty) return eventPage(ctx, q, { v, qty, key: requestKey }, 409); throw new UserError(`Only ${res.onHand} of ${v.title} recorded in stock. If you have more, update the count in Inventory first.`, 409); }
    if (!res.repeat) log(ctx, `Sold in person: ${qty} × ${v.title}${v.label ? ` (${v.label})` : ''}`, `/admin/inventory/${v.id}`); go(ctx, `/admin/event${q ? `?q=${encodeURIComponent(q)}` : ''}`, `Sold ${qty} × ${v.title}. Your website is up to date.`);
  });
  r.post('/admin/event/undo', A, (ctx) => { orders.tx(() => stock.undoEventSale(Number(ctx.body.get('id')), ctx.user.id)); log(ctx, 'Undid an in-person sale', '/admin/event'); go(ctx, '/admin/event', 'Undone. The item is back in stock.'); });

  // ---- categories, collections, types, markets ----
  for (const kind of ['categories', 'collections']) {
    const all = () => catalog[kind](true), one = (id) => found(all().find((g) => g.id === Number(id)));
    r.get(`/admin/${kind}`, A, (ctx) => page(ctx, 'groups', { kind, list: all() }));
    r.get(`/admin/${kind}/:id`, A, (ctx, { id }) => { const g = id === 'new' ? null : one(id); page(ctx, 'groupForm', { kind, g, value: g || { published: 1, in_menu: 1 } }); });
    r.post(`/admin/${kind}/:id`, FORM, async (ctx, { id }) => {
      const g = id === 'new' ? null : one(id), d = Object.fromEntries(ctx.body); d.published = d.published === '1'; d.in_menu = d.in_menu === '1';
      try { const up = ctx.files.find((f) => f.field === 'file_image_id'); if (up) d.image_id = (await media.add(up.data, up.name)).id; const n = catalog.saveGroup(kind, g?.id, d); log(ctx, `${g ? 'Updated' : 'Added'} ${oneLine(d.name, 60)}`, `/admin/${kind}/${n}`); go(ctx, `/admin/${kind}`, 'Saved.'); }
      catch (e) { if (!(e instanceof UserError)) throw e; page(ctx, 'groupForm', { kind, g, value: { ...d, image_id: Number(d.image_id) || null }, error: e.message }, 422); }
    });
    r.post(`/admin/${kind}/:id/delete`, A, (ctx, { id }) => { const g = one(id); db.prepare(`DELETE FROM ${kind} WHERE id=?`).run(g.id); db.prepare('DELETE FROM slug_redirects WHERE kind=? AND target_id=?').run(kind === 'categories' ? 'category' : 'collection', g.id); log(ctx, `Deleted ${g.name}`); go(ctx, `/admin/${kind}`, `${g.name} was deleted.`); });
  }
  r.get('/admin/types', A, (ctx) => page(ctx, 'typesPage', { list: catalog.types(), library: FIELD_LIBRARY }));
  r.post('/admin/types', A, (ctx) => {
    const b = ctx.body, name = oneLine(b.get('name'), 40), id = Number(b.get('id')) || 0; if (!name) throw new UserError('Give the type a name.'); if (db.prepare('SELECT 1 FROM product_types WHERE name=? AND id!=?').get(name, id)) throw new UserError('There is already a type with that name.');
    const own = String(b.get('custom') || '').split('\n').map((l) => oneLine(l, 40)).filter(Boolean).slice(0, 12).map((label) => ({ key: `x_${slugify(label).replace(/-/g, '_')}`.slice(0, 40), label }));
    const fields = JSON.stringify([...b.getAll('field').filter((k) => Object.hasOwn(FIELD_LIBRARY, k)).map((key) => ({ key, label: FIELD_LIBRARY[key] })), ...own]), care = oneLine(b.get('care_heading'), 40) || 'Care';
    if (id) db.prepare('UPDATE product_types SET name=?, fields=?, care_heading=? WHERE id=?').run(name, fields, care, id); else db.prepare('INSERT INTO product_types (name,fields,care_heading,sort) VALUES (?,?,?,(SELECT COUNT(*) FROM product_types))').run(name, fields, care);
    log(ctx, `Saved product type ${name}`, '/admin/types'); go(ctx, '/admin/types', 'Saved.');
  });
  const marketPage = (ctx, x, status) => page(ctx, 'markets', { list: db.prepare('SELECT * FROM markets WHERE day>=? ORDER BY day').all(today()), ...x }, status);
  r.get('/admin/markets', A, (ctx) => marketPage(ctx));
  r.post('/admin/markets', A, (ctx) => {
    const m = Object.fromEntries([['day', 10], ['title', 80], ['hours', 60], ['place', 120], ['note', 200]].map(([k, n]) => [k, oneLine(ctx.body.get(k), n)])), ok = /^\d{4}-\d\d-\d\d$/.test(m.day) && !Number.isNaN(Date.parse(m.day)) && new Date(m.day).toISOString().startsWith(m.day);
    const error = !ok ? 'Choose a date.' : m.day < today() ? 'That date has already passed.' : !m.title ? 'Enter the market name.' : ''; if (error) return marketPage(ctx, { value: m, error }, 422);
    db.prepare('INSERT INTO markets (title,day,hours,place,note,created_at) VALUES (?,?,?,?,?,?)').run(m.title, m.day, m.hours, m.place, m.note, now()); log(ctx, `Added market date ${m.day}`, '/admin/markets'); go(ctx, '/admin/markets', 'Date added.');
  });
  r.post('/admin/markets/:id/delete', A, (ctx, { id }) => { db.prepare('DELETE FROM markets WHERE id=?').run(Number(id)); go(ctx, '/admin/markets', 'Date removed.'); });

  // ---- website text and photos ----
  const isContent = (k) => found(Object.hasOwn(CONTENT, k));
  r.get('/admin/content', A, (ctx) => page(ctx, 'contentList', { sections: Object.entries(CONTENT).map(([key, d]) => ({ key, title: d.title })), drafts: settings.drafts() }));
  r.post('/admin/content/publish', A, (ctx) => { for (const k of settings.drafts()) settings.publish(k); log(ctx, 'Published website changes', '/admin/content'); go(ctx, '/admin/content', 'Your changes are on the website.'); });
  const contentPage = (ctx, key, x, status) => page(ctx, 'contentForm', { key, def: CONTENT[key], value: settings.content(key, true), errors: {}, isDraft: settings.drafts().includes(key), ...x }, status);
  r.get('/admin/content/:key', A, (ctx, { key }) => { isContent(key); contentPage(ctx, key); });
  r.post('/admin/content/:key', FORM, async (ctx, { key }) => { isContent(key); const x = await readForm(ctx, CONTENT[key]); if (Object.keys(x.errors).length) return contentPage(ctx, key, x, 422); settings.setDraft(key, x.value); go(ctx, `/admin/content/${key}`, 'Saved as a draft. Preview it, then publish.'); });
  r.post('/admin/content/:key/publish', A, (ctx, { key }) => { isContent(key); settings.publish(key); log(ctx, `Published: ${CONTENT[key].title}`, `/admin/content/${key}`); go(ctx, `/admin/content/${key}`, 'Your changes are on the website.'); });
  r.post('/admin/content/:key/discard', A, (ctx, { key }) => { isContent(key); settings.discard(key); go(ctx, `/admin/content/${key}`, 'Changes undone.'); });
  r.get('/admin/photos', A, (ctx) => page(ctx, 'photos', { list: media.all().slice(0, 300).map((m) => ({ ...m, used: media.usage(m.id) })) }));
  r.post('/admin/photos', FORM, async (ctx) => { const bad = []; let n = 0; for (const f of ctx.files) { try { await media.add(f.data, f.name); n++; } catch (e) { if (!(e instanceof UserError)) throw e; bad.push(e.message); } } ctx.flash(bad.length ? 'error' : 'ok', `${n} added. ${bad.join(' ')}`); ctx.redirect('/admin/photos'); });
  r.post('/admin/photos/:id', A, (ctx, { id }) => { db.prepare('UPDATE media SET alt=? WHERE id=?').run(oneLine(ctx.body.get('alt'), 200), Number(id)); go(ctx, '/admin/photos', 'Description saved.'); });
  r.post('/admin/photos/:id/delete', A, (ctx, { id }) => { media.remove(Number(id)); go(ctx, '/admin/photos', 'Photo deleted.'); });

  // ---- emails, people, system ----
  r.get('/admin/messages', A, (ctx) => page(ctx, 'messages', { list: db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 200').all() }));
  r.post('/admin/messages/:id/retry', A, async (ctx, { id }) => { mail.retry(Number(id)); await mail.flush(); const m = db.prepare('SELECT status,last_error FROM notifications WHERE id=?').get(Number(id)); if (m?.status === 'sent') return go(ctx, '/admin/messages', 'Sent.'); throw new UserError(`Not sent. ${m?.last_error || 'We will keep trying.'}`); });
  const teamPage = (ctx, link) => page(ctx, 'team', { list: db.prepare('SELECT * FROM users ORDER BY id').all(), link });
  r.get('/admin/team', A, (ctx) => teamPage(ctx));
  r.post('/admin/team', MONEY, (ctx) => { const { link, user } = auth.invite({ email: ctx.body.get('email') || '', name: ctx.body.get('name') || '', role: ctx.body.get('role') }); log(ctx, `Invited ${user.name}`, '/admin/team'); teamPage(ctx, link); });
  r.post('/admin/team/:id', MONEY, (ctx, { id }) => { const u = found(db.prepare('SELECT * FROM users WHERE id=?').get(Number(id))); if (u.id === ctx.user.id) throw new UserError('You cannot turn off your own account.'); const off = ctx.body.get('do') === 'disable'; auth.setStatus(u.id, off ? 'disabled' : u.password_hash ? 'active' : 'invited'); log(ctx, `Turned ${off ? 'off' : 'on'} sign-in for ${u.name}`, '/admin/team'); go(ctx, '/admin/team', 'Saved.'); });
  r.get('/admin/signups', OWNER, (ctx) => page(ctx, 'signups', { list: db.prepare('SELECT * FROM subscribers ORDER BY id DESC').all() }));
  r.get('/admin/signups.csv', OWNER, (ctx) => ctx.text(`email,agreed_to,date\r\n${db.prepare('SELECT * FROM subscribers ORDER BY id').all().map((x) => [x.email, x.consent, new Date(x.created_at).toISOString().slice(0, 10)].map((v) => `"${String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`).join(',')).join('\r\n')}\r\n`, 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="email-signups.csv"' }));
  r.post('/admin/signups/:id/delete', OWNER, (ctx, { id }) => { db.prepare('DELETE FROM subscribers WHERE id=?').run(Number(id)); go(ctx, '/admin/signups', 'Removed.'); });
  r.get('/admin/system', A, (ctx) => page(ctx, 'system', { facts: [['Environment', cfg.appEnv], ['Real payments', cfg.livePayments ? 'On' : 'Off'], ['Version', cfg.commit.slice(0, 7) || 'development'], ['Background jobs', now() - app.jobs.lastTick < 5 * 60e3 ? 'Running' : 'Late'], ['Email', mail.ready() ? (cfg.mailAllow ? `Test addresses only (${cfg.mailAllow.length})` : 'On') : 'Not connected'], ['Search engines', cfg.allowIndexing ? 'Allowed' : 'Blocked']], errors: db.prepare('SELECT * FROM errors ORDER BY last_at DESC LIMIT 30').all(), events: db.prepare('SELECT * FROM payment_events ORDER BY id DESC LIMIT 30').all() }));
}
module.exports = { adminRoutes };
