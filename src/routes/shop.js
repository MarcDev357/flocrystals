// Storefront routes.
'use strict';
const V = require('../views/shop');
const { sha256, now, clean, oneLine, isEmail, UserError, US_STATES } = require('../util');
const PER_PAGE = 24;
const POLICIES = { returns: 'Returns and refunds', shipping: 'Shipping and pickup', privacy: 'Privacy', terms: 'Terms of sale' };

function shopRoutes(r, app) {
  const { cfg, db, settings, catalog, media, cart, orders, payments, limit, mail } = app;
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: settings.get('address').timezone }).format(now());

  function shopContext(ctx, { preview = false, previewBack } = {}) {
    const store = settings.get('store'), seo = settings.get('seo'), policies = settings.get('policies'), content = {};
    const name = [store.name, store.tagline].filter(Boolean).join(' ');
    return {
      sandbox: cfg.sandbox, indexable: cfg.allowIndexing, base: cfg.baseUrl, name, shortName: store.name, tagline: store.tagline || '', about: store.about || '', logo: media.get(store.logo), share: media.get(seo.share_image || settings.content('hero').image),
      homeTitle: seo.title || name, homeDescription: seo.description || store.about || settings.content('hero').intro || '',
      contact: settings.get('contact'), address: settings.get('address'), social: settings.get('social'), fulfillment: settings.get('fulfillment'), currency: settings.get('address').currency,
      content: (k) => (content[k] ||= settings.content(k, preview)), img: (id) => media.get(id), asset: app.asset, umami: preview ? null : cfg.umami,
      menu: catalog.categories().filter((c) => c.in_menu), collections: catalog.collections().filter((c) => c.n), policyLinks: Object.entries(POLICIES).filter(([k]) => policies[k]).map(([slug, title]) => ({ slug, title })),
      bagCount: cart.count(cart.find(ctx)), flash: ctx.takeFlash(), preview, previewBack, payLabel: payments.active() ? payments.label(payments.active().name) : '',
    };
  }
  app.shopContext = shopContext;
  // Staff can look at unpublished text on the real pages with ?preview=1
  const page = (path, fn) => r.get(path, (ctx) => { if (ctx.query.get('preview') === '1') app.auth.load(ctx); const s = shopContext(ctx, { preview: ctx.query.get('preview') === '1' && !!ctx.user }); return fn(ctx, s); });
  const notFound = (ctx) => ctx.html(V.message(shopContext(ctx), { title: 'We could not find that page', text: 'It may have moved, or the item may have sold.', back: '/shop', label: 'See everything' }), 404);
  app.notFound = notFound;

  page('/', (ctx, s) => ctx.html(V.home(s, { categories: catalog.categories().filter((c) => c.in_menu), featured: catalog.list({ featured: true, limit: 8 }).items, next: db.prepare('SELECT * FROM markets WHERE day>=? ORDER BY day LIMIT 1').get(today()) })));
  page('/find-flo', (ctx, s) => ctx.html(V.findFlo(s, { markets: db.prepare('SELECT * FROM markets WHERE day>=? ORDER BY day LIMIT 40').all(today()) })));
  page('/about', (ctx, s) => ctx.html(V.about(s)));
  page('/contact', (ctx, s) => ctx.html(V.contact(s)));
  page('/faq', (ctx, s) => ctx.html(V.faq(s)));
  r.get('/policies/:slug', (ctx, { slug }) => { const t = Object.hasOwn(POLICIES, slug) && settings.get('policies')[slug]; return t ? ctx.html(V.text(shopContext(ctx), { title: POLICIES[slug], body: t, canonical: `/policies/${slug}` })) : notFound(ctx); });

  function listing(ctx, opts, filter) {
    const sort = ['newest', 'price-low', 'price-high'].includes(ctx.query.get('sort')) ? ctx.query.get('sort') : '', pg = Math.max(1, Math.min(500, parseInt(ctx.query.get('page'), 10) || 1));
    const { items, total } = catalog.list({ ...filter, sort, limit: PER_PAGE, offset: (pg - 1) * PER_PAGE }); const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    if (pg > pages) return notFound(ctx);
    ctx.html(V.listing(shopContext(ctx), { ...opts, items, total, page: pg, pages, sort, noindex: opts.noindex || !!sort }));
  }
  r.get('/shop', (ctx) => listing(ctx, { title: 'Everything on the table', path: '/shop', active: 'shop' }, {}));
  r.get('/search', (ctx) => { const q = oneLine(ctx.query.get('q') || '', 80); listing(ctx, { title: 'Search', path: '/search', search: q, noindex: true }, q ? { q } : { q: '\u0000none' }); });
  r.get('/shop/:slug', (ctx, { slug }) => {
    const p = catalog.publicBySlug(slug);
    if (!p) { const to = catalog.redirectFor('product', slug); return to ? ctx.redirect(`/shop/${to}`, 301) : notFound(ctx); }
    const same = catalog.list({ category: p.category_id || undefined, exclude: p.id, limit: 4 }).items, rest = catalog.list({ exclude: p.id, limit: 12 }).items.filter((x) => !same.some((y) => y.id === x.id));
    ctx.html(V.product(shopContext(ctx), p, { more: [...same, ...rest].slice(0, 4) }));
  });

  // ---- bag ----
  const bagData = (ctx) => { const c = cart.find(ctx), lines = cart.lines(c); return { lines, subtotal: lines.reduce((a, l) => a + l.total, 0), closed: orders.canCheckout() }; };
  r.get('/bag', (ctx) => ctx.html(V.bag(shopContext(ctx), bagData(ctx))));
  r.post('/bag/add', (ctx) => {
    const wantsJson = (ctx.req.headers.accept || '').includes('application/json');
    if (!limit(`bag:${ctx.ip}`, 120, 60e3)) throw new UserError('Too many tries. Please wait a minute.', 429);
    const id = Number(ctx.body.get('variant')), qty = Number(ctx.body.get('qty') || 1);
    try {
      const existed = catalog.sellable(id); if (!existed) throw new UserError('Please choose an option first.');
      const c = cart.ensure(ctx), v = cart.add(c, id, qty), text = `${v.title}${v.label ? ` (${v.label})` : ''} is in your bag.`;
      if (wantsJson) return ctx.json({ ok: true, count: cart.count(c), text }); ctx.flash('ok', text); ctx.redirect('/bag');
    } catch (e) { if (!(e instanceof UserError)) throw e; if (wantsJson) return ctx.json({ ok: false, text: e.message }, e.status); ctx.flash('error', e.message); const back = catalog.sellable(id); ctx.redirect(back?.visible ? `/shop/${back.slug}` : '/shop'); }
  });
  r.post('/bag/update', (ctx) => { const c = cart.find(ctx); if (c) { const q = Number(ctx.body.get('qty')); if (ctx.body.get('action') === 'remove') cart.set(c, Number(ctx.body.get('variant')), 0); else if (Number.isInteger(q) && q >= 0) cart.set(c, Number(ctx.body.get('variant')), q); } ctx.redirect('/bag'); });

  // ---- checkout ----
  const openCart = (ctx) => { const c = cart.find(ctx); if (!c || !cart.count(c)) { ctx.redirect('/bag'); return null; } const closed = orders.canCheckout(); if (closed) { ctx.flash('error', closed); ctx.redirect('/bag'); return null; } if (cart.lines(c).some((l) => l.problem)) { ctx.redirect('/bag'); return null; } return c; };
  r.get('/checkout', (ctx) => { const c = openCart(ctx); if (!c) return; const q = orders.quote(c); ctx.html(V.checkout(shopContext(ctx), { q, d: q.details || {}, errors: {} })); });
  r.post('/checkout', (ctx) => {
    const c = openCart(ctx); if (!c) return; const b = ctx.body, q = orders.quote(c), errors = {};
    const d = { name: oneLine(b.get('name'), 120), email: oneLine(b.get('email'), 254), phone: oneLine(b.get('phone'), 30), note: clean(b.get('note'), 500), method_id: b.get('method_id') || '', address: { line1: oneLine(b.get('line1'), 120), line2: oneLine(b.get('line2'), 120), city: oneLine(b.get('city'), 80), state: b.get('state') || '', zip: oneLine(b.get('zip'), 10) } };
    if (!d.name) errors.name = 'Enter your name.'; if (!isEmail(d.email)) errors.email = 'Enter an email address, such as you@example.com.';
    if (d.phone && d.phone.replace(/\D/g, '').length < 10) errors.phone = 'Enter a phone number with area code, or leave it empty.';
    const m = q.options.find((o) => o.id === d.method_id); if (!m) errors.method_id = 'Choose how you would like to get your order.';
    if (m?.method === 'ship') {
      const a = d.address; if (!a.line1) errors.line1 = 'Enter your street address.'; if (!a.city) errors.city = 'Enter your city.'; if (!US_STATES.includes(a.state)) errors.state = 'Choose your state.'; if (!/^\d{5}(-\d{4})?$/.test(a.zip)) errors.zip = 'Enter a 5-digit ZIP code.';
      if (String(settings.get('fulfillment').exclude_states || '').toUpperCase().split(/[\s,]+/).includes(a.state)) errors.state = `Sorry, we do not ship to ${a.state}.`;
    } else d.address = null;
    if (Object.keys(errors).length) return ctx.html(V.checkout(shopContext(ctx), { q, d: { ...d, address: d.address || {} }, errors }), 422);
    cart.setDetails(c, d); ctx.redirect('/checkout/review');
  });
  // The same bag, details and price give the same key, so pressing Pay twice makes one order. A finished or ended order moves it on.
  const keyFor = (c, q) => { const n = db.prepare("SELECT COUNT(*) n FROM orders WHERE cart_id=? AND status!='pending'").get(c.id).n; return sha256(`${cfg.secret}|${c.id}|${n}|${q.total}|${c.checkout}|${q.lines.map((l) => `${l.id}x${l.qty}`).join()}`).slice(0, 40); };
  r.get('/checkout/review', (ctx) => { const c = openCart(ctx); if (!c) return; const q = orders.quote(c); if (!q.chosen) return ctx.redirect('/checkout'); ctx.html(V.review(shopContext(ctx), { q, requestKey: keyFor(c, q) })); });
  r.post('/checkout/pay', async (ctx) => {
    if (!limit(`pay:${ctx.ip}`, 20, 10 * 60e3)) throw new UserError('Too many payment tries. Please wait a few minutes.', 429, { back: '/checkout/review' });
    const c = cart.find(ctx); if (!c) return ctx.redirect('/bag');
    const key = String(ctx.body.get('key') || ''), prior = db.prepare('SELECT * FROM orders WHERE request_key=? AND cart_id=?').get(key, c.id);
    if (prior) return ctx.redirect(prior.status === 'pending' ? `/checkout/pay/${prior.token}` : `/order/${prior.token}`);
    const q = orders.quote(c); if (!q.lines.length) return ctx.redirect('/bag'); if (!q.chosen) return ctx.redirect('/checkout');
    if (key !== keyFor(c, q)) throw new UserError('Your bag changed. Please check it once more before paying.', 409, { back: '/checkout/review' });
    const o = await orders.place(c, { seenTotal: Number(ctx.body.get('total')), requestKey: key });
    ctx.redirect(o.status === 'pending' ? `/checkout/pay/${o.token}` : `/order/${o.token}`);
  });
  const orderOr404 = (ctx, t) => { const o = orders.byToken(t); if (!o) notFound(ctx); return o; };
  r.get('/checkout/pay/:token', (ctx, { token }) => { const o = orderOr404(ctx, token); if (!o) return; if (o.status !== 'pending') return ctx.redirect(`/order/${token}`); const p = orders.payment(o.id); ctx.html(V.goPay(shopContext(ctx), { url: p?.url })); });
  // Coming back from the payment page proves nothing, so we ask the payment company.
  const check = async (o) => { const p = orders.payment(o.id); if (o.payment_status === 'unpaid' && p?.checkout_id) { try { return await orders.reconcile(p); } catch (e) { app.log.error('return', e); return 'unknown'; } } return o.payment_status === 'unpaid' ? 'open' : 'paid'; };
  r.get('/checkout/return/:token', async (ctx, { token }) => { const o = orderOr404(ctx, token); if (!o) return; if (!limit(`return:${token}`, 40, 60e3)) throw new UserError('Please wait a moment, then refresh.', 429); await check(o); ctx.redirect(`/order/${token}?from=pay`); });
  r.get('/checkout/cancel/:token', async (ctx, { token }) => { const o = orderOr404(ctx, token); if (!o) return; const st = o.status === 'pending' ? await orders.close(o, 'Customer left the payment page') : 'closed'; if (st === 'paid' || o.payment_status !== 'unpaid') return ctx.redirect(`/order/${token}`); ctx.flash('ok', 'You were not charged. Your bag is still here.'); ctx.redirect('/bag'); });
  r.get('/order/:token', (ctx, { token }) => { const o = orderOr404(ctx, token); if (!o) return; o.refunded = orders.refundedCents(o.id); ctx.html(V.order(shopContext(ctx), { o, items: orders.items(o.id), waiting: o.status === 'pending' && ctx.query.get('from') === 'pay' })); });
  r.get('/order/:token/status', async (ctx, { token }) => { const o = orders.byToken(token); if (!o) return ctx.json({}, 404); if (!limit(`poll:${token}`, 40, 60e3)) return ctx.json({ wait: true }); await check(o); const n = orders.byToken(token); ctx.json({ done: n.status !== 'pending' }); });

  r.post('/signup', (ctx) => {
    if (!limit(`signup:${ctx.ip}`, 8, 3600e3)) throw new UserError('Too many tries. Please come back later.', 429);
    const email = oneLine(ctx.body.get('email'), 254).toLowerCase(); if (!isEmail(email)) { ctx.flash('error', 'That does not look like an email address.'); return ctx.redirect('/'); }
    db.prepare('INSERT OR IGNORE INTO subscribers (email,consent,created_at) VALUES (?,?,?)').run(email, settings.content('footer').signup || 'Market dates and new batches', now());
    ctx.flash('ok', 'Thank you! You are on the list.'); ctx.redirect('/');
  });

  // ---- payment webhooks ----
  r.post('/webhooks/:provider', { raw: true }, async (ctx, { provider }) => {
    if (!payments.has(provider)) return ctx.json({ error: 'not found' }, 404);
    let ev; try { ev = await payments.get(provider).parseEvent(ctx.rawBody, ctx.req.headers); } catch (e) { return ctx.json({ error: e instanceof UserError ? e.message : 'bad request' }, e instanceof UserError ? e.status : 400); }
    try { ctx.json({ ok: true, result: await orders.handleEvent(provider, ev) }); } catch (e) { app.log.error('webhook', e); ctx.json({ error: 'try again' }, 500); }
  });
  if (cfg.sandbox) {
    const P = payments.get('practice');
    r.get('/practice-pay/:id', (ctx, { id }) => { const c = P.get(id); return c ? ctx.html(V.practice(shopContext(ctx), { c })) : notFound(ctx); });
    r.post('/practice-pay/:id', async (ctx, { id }) => {
      const c = P.get(id); if (!c) return notFound(ctx); const act = ctx.body.get('do');
      if (act === 'cancel') return ctx.redirect(new URL(c.cancel_url).pathname);
      if (act === 'decline') { ctx.flash('error', 'Your card was declined. You have not been charged. Please try again.'); return ctx.redirect(`/practice-pay/${id}`); }
      if (P.pay(id) && act !== 'slow') { const e = P.event('payment.paid', { checkout: id }); await orders.handleEvent('practice', await P.parseEvent(e.raw, { 'x-practice-signature': e.signature })); }
      ctx.redirect(act === 'slow' ? `/order/${c.return_url.split('/').pop()}?from=pay` : new URL(c.return_url).pathname);
    });
  }

  // ---- for search engines ----
  r.get('/robots.txt', (ctx) => ctx.text(cfg.allowIndexing ? `User-agent: *\nDisallow: /admin\nDisallow: /bag\nDisallow: /checkout\nDisallow: /order\nDisallow: /search\n\nSitemap: ${cfg.baseUrl}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n'));
  const real = () => catalog.list().items.filter((p) => !p.is_sample);
  r.get('/sitemap.xml', (ctx) => {
    const day = (t) => new Date(t).toISOString().slice(0, 10), x = (u, t) => `<url><loc>${cfg.baseUrl}${u}</loc>${t ? `<lastmod>${day(t)}</lastmod>` : ''}</url>`;
    const urls = [x('/'), x('/shop'), x('/find-flo'), x('/about'), x('/contact'), ...((settings.content('faq').items || []).length ? [x('/faq')] : []), ...catalog.categories().filter((c) => c.n).map((c) => x(`/${c.slug}`)), ...catalog.collections().filter((c) => c.n).map((c) => x(`/collections/${c.slug}`)), ...real().map((p) => x(`/shop/${p.slug}`, p.updated_at)), ...Object.keys(POLICIES).filter((k) => settings.get('policies')[k]).map((k) => x(`/policies/${k}`))];
    ctx.text(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, 'application/xml; charset=utf-8');
  });
  r.get('/llms.txt', (ctx) => {
    const s = shopContext(ctx), c = s.contact;
    ctx.text([`# ${s.name}`, '', s.about ? `> ${s.about}` : '', '', s.content('about').text || '', '', '## Shop', ...catalog.categories().filter((k) => k.n).map((k) => `- [${k.name}](${s.base}/${k.slug})${k.description ? `: ${k.description.replace(/\s+/g, ' ')}` : ''}`), '', '## In person', `${s.content('market').text || ''} Dates: ${s.base}/find-flo`, '', '## Contact', ...[c.phone && `- Phone: ${c.phone}`, c.email && `- Email: ${c.email}`, `- ${s.base}/contact`].filter(Boolean)].join('\n').replace(/\n{3,}/g, '\n\n'));
  });
  r.get('/healthz', (ctx) => { db.prepare('SELECT 1').get(); const late = now() - app.jobs.lastTick > 5 * 60e3; ctx.json({ ok: !late, commit: cfg.commit.slice(0, 7), jobs: late ? 'late' : 'ok' }, late ? 503 : 200); });

  r.get('/collections/:slug', (ctx, { slug }) => group(ctx, 'collection', catalog.collections().find((c) => c.slug === slug), slug));
  r.get('/:slug', (ctx, { slug }) => group(ctx, 'category', catalog.categories().find((c) => c.slug === slug), slug));      // last: category pages
  function group(ctx, kind, g, slug) {
    const base = kind === 'category' ? '/' : '/collections/';
    if (!g) { const to = catalog.redirectFor(kind, slug); return to ? ctx.redirect(base + to, 301) : notFound(ctx); }
    listing(ctx, { title: g.name, intro: g.description, path: base + g.slug, active: kind === 'category' ? g.slug : '', group: g, seoTitle: g.seo_title, seoDescription: g.seo_description }, { [kind]: g.id });
  }
}
module.exports = { shopRoutes, POLICIES };
