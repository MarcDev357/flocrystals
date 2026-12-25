// Puts the pieces together and answers requests. Listens on 127.0.0.1 only; nginx is in front.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { http, Router, Ctx, readRaw, readMultipart, securityHeaders, staticFiles, TYPES } = require('./http');
const { loadConfig } = require('./config');
const { open, migrate } = require('./db');
const { now, sha256, safeEqual, UserError } = require('./util');
const V = require('./views/shop');

function createLog(db, quiet) {
  const line = (level, place, message, extra) => { if (!quiet) process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), level, place, message, ...extra })}\n`); };
  return {
    info: (place, message, extra) => line('info', place, message, extra),
    // Email addresses and long secrets never reach the log.
    error(place, e) {
      const message = String(e?.message || e).replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[email]').replace(/\b(sk|rk|whsec|sq0\w+|EAAA)[\w-]{8,}/g, '[secret]').slice(0, 300);
      line('error', place, message, { stack: String(e?.stack || '').split('\n').slice(1, 4).map((s) => s.trim()) });
      try { db.prepare('INSERT INTO errors (place,message,first_at,last_at) VALUES (?,?,?,?) ON CONFLICT(place,message) DO UPDATE SET count=count+1, last_at=excluded.last_at').run(place, message, now(), now()); } catch { /* logging must not break the request */ }
    },
  };
}

function createApp(cfg, { db = open(path.join(cfg.dataDir, 'store.db')), transport, payment = {}, quiet = false } = {}) {
  migrate(db);
  const app = { cfg, db, quiet, jobs: { lastTick: now() } };
  app.log = createLog(db, quiet);
  app.settings = require('./settings').createSettings(db);
  app.media = require('./media').createMedia(db, cfg, app.settings);
  app.mail = require('./mail').createMail(db, cfg, app.settings, transport);
  app.auth = require('./auth').createAuth(db, cfg, app.mail);
  app.limit = require('./auth').createLimiter();
  app.stock = require('./stock').createStock(db, app);
  app.catalog = require('./catalog').createCatalog(db, cfg, app.stock, app.media);
  app.cart = require('./cart').createCart(db, cfg, app.catalog);
  app.payments = require('./payments').createPayments(db, cfg, app.settings, { log: app.log, overrides: payment });
  app.orders = require('./orders').createOrders(db, cfg, app);
  app.secHeaders = securityHeaders(cfg);

  const assets = staticFiles(path.join(__dirname, '..', 'public'), '/assets'), versions = new Map();
  for (const [u, f] of assets) versions.set(u, sha256(fs.readFileSync(f)).slice(0, 10));
  app.asset = (name) => `/assets/${name}?v=${versions.get(`/assets/${name}`) || ''}`;

  const router = new Router();
  require('./routes/admin').adminRoutes(router, app);
  require('./routes/shop').shopRoutes(router, app);

  function sendFile(ctx, file, cache) {
    let st; try { st = fs.statSync(file); } catch { return app.notFound(ctx); }
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, h = { ...app.secHeaders, 'Content-Type': TYPES[path.extname(file)], 'Content-Length': st.size, 'Cache-Control': cache, ETag: etag };
    if (ctx.req.headers['if-none-match'] === etag) { ctx.res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); return ctx.res.end(); }
    ctx.res.writeHead(200, h); if (ctx.method === 'HEAD') return ctx.res.end(); fs.createReadStream(file).on('error', () => ctx.res.destroy()).pipe(ctx.res);
  }
  // Every change must come from our own pages: checked by the browser's own headers here, and by a token in the back office.
  function sameSite(ctx) { const f = ctx.req.headers['sec-fetch-site'], o = ctx.req.headers.origin; if (o) return o === cfg.baseUrl; return f === 'same-origin'; }

  async function handle(req, res) {
    let ctx;
    try {
      try { ctx = new Ctx(req, res, app); } catch { res.writeHead(400); return res.end(); }
      if (['GET', 'HEAD'].includes(ctx.method)) {
        if (ctx.path === '/favicon.ico') return sendFile(ctx, assets.get('/assets/img/icon.svg'), 'public, max-age=86400');
        if (assets.has(ctx.path)) return sendFile(ctx, assets.get(ctx.path), ctx.query.has('v') || ctx.path.startsWith('/assets/fonts/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
        if (ctx.path.startsWith('/media/')) { const f = app.media.file(ctx.path.slice(7)); return f ? sendFile(ctx, f, 'public, max-age=31536000, immutable') : app.notFound(ctx); }
      }
      if (ctx.path.length > 1 && ctx.path.endsWith('/')) return ctx.redirect(ctx.path.replace(/\/+$/, '') + ctx.url.search || '/', 301);
      const { route, params, status } = router.find(ctx.method, ctx.path);
      if (!route) { if (status === 405) return ctx.send(405, 'text/plain', 'Not allowed'); return ctx.path.startsWith('/admin') ? ctx.redirect('/admin') : app.notFound(ctx); }
      const o = route.opts;
      if (ctx.method === 'POST') {
        if (o.raw) ctx.rawBody = await readRaw(req, 512 * 1024);
        else {
          if (!sameSite(ctx)) throw new UserError('That request did not come from this site. Please go back and try again.', 403);
          if (o.admin && !app.admin.gate(ctx, o)) return;                     // signed in before anything is read
          const type = req.headers['content-type'] || '';
          if (type.startsWith('multipart/form-data')) { if (!o.multipart) throw new UserError('That form could not be read.', 415); Object.assign(ctx, await readMultipart(req)); }
          else ctx.body = new URLSearchParams((await readRaw(req, 256 * 1024)).toString('utf8'));
          if (o.admin && !safeEqual(ctx.body.get('_csrf') || '', ctx.session.csrf)) throw new UserError('This page was open for a long time. Please try again.', 403);
        }
      } else if (o.admin && !app.admin.gate(ctx, o)) return;
      await route.handler(ctx, params);
    } catch (e) {
      const known = e instanceof UserError; if (!known) app.log.error(`${req.method} ${String(req.url).split('?')[0].replace(/[\w-]{30,}/g, ':token')}`, e);
      if (!ctx || res.headersSent) { res.destroy(); return; }
      const status = known ? e.status : 500, text = known ? e.message : 'Something went wrong on our side. Please try again in a moment.';
      try {
        if (ctx.path.startsWith('/admin') && ctx.user) return app.admin.fail(ctx, e, text, status);
        if (known && e.back) { ctx.flash('error', text); return ctx.redirect(e.back); }
        ctx.html(V.message(app.shopContext(ctx), { title: status === 500 ? 'Sorry about that' : 'Please check this', text }), status);
      } catch (e2) { app.log.error('error-page', e2); if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Something went wrong.'); } }
    }
  }
  app.server = http.createServer({ requestTimeout: 120e3, headersTimeout: 20e3 }, handle);
  let busy = false;
  app.tick = async () => {
    if (busy) return; busy = true;
    try { await app.orders.tick(); await app.mail.flush(); app.jobs.lastTick = now(); } catch (e) { app.log.error('job', e); } finally { busy = false; }
  };
  app.daily = async () => { try { await app.payments.maintain(); app.auth.cleanup(); app.cart.cleanup(); db.prepare('DELETE FROM payment_events WHERE received_at<?').run(now() - 400 * 864e5); db.prepare('DELETE FROM errors WHERE last_at<?').run(now() - 60 * 864e5); } catch (e) { app.log.error('daily', e); } };
  return app;
}

if (require.main === module) {
  const cfg = loadConfig(), app = createApp(cfg);
  app.server.listen(cfg.port, cfg.host, () => app.log.info('start', `listening on ${cfg.host}:${cfg.port}`, { env: cfg.appEnv, payments: cfg.mode, commit: cfg.commit.slice(0, 7) }));
  const fast = setInterval(app.tick, 15e3), slow = setInterval(app.daily, 6 * 3600e3); app.tick(); app.daily();
  const stop = () => { clearInterval(fast); clearInterval(slow); app.server.close(() => { app.db.close(); process.exit(0); }); app.server.closeIdleConnections(); setTimeout(() => process.exit(0), 8000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = { createApp };
