'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const sharp = require('sharp');
const { loadConfig } = require('../src/config'), { createApp } = require('../src/server');
const TEST_TO = 'approved@example.com';

async function start({ env = {}, payment, transport } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-')), port = 20000 + crypto.randomInt(30000), sent = [];
  const cfg = loadConfig({ APP_ENV: 'sandbox', BASE_URL: `http://localhost:${port}`, APP_SECRET: 'ab'.repeat(32), DATA_DIR: dir, MAIL_FROM: 'store@example.com', MAIL_TEST_RECIPIENTS: `${TEST_TO},flo@example.com,support@example.com`, ...env });
  const app = createApp(cfg, { quiet: true, payment, transport: transport || { sendMail: async (m) => { sent.push(m); } } });
  await new Promise((r) => app.server.listen(port, '127.0.0.1', r));
  return { app, db: app.db, cfg, base: `http://localhost:${port}`, sent, dir, stop: () => new Promise((r) => { app.server.close(() => { app.db.close(); fs.rmSync(dir, { recursive: true }); r(); }); app.server.closeAllConnections(); }) };
}
// A browser with cookies. Follows no redirects by itself.
function browser(s) {
  const jar = {}, url = (p) => (p.startsWith('http') ? p : s.base + p);
  const b = {
    jar, csrf: '',
    async req(p, o = {}) {
      const r = await fetch(url(p), { redirect: 'manual', ...o, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), origin: s.base, ...o.headers } });
      for (const c of r.headers.getSetCookie()) { const [k, ...v] = c.split(';')[0].split('='); jar[k] = v.join('='); }
      const text = await r.text(), m = /name="_csrf" value="([^"]+)"/.exec(text); if (m) b.csrf = m[1];
      return { status: r.status, text, to: r.headers.get('location'), headers: r.headers };
    },
    get: (p) => b.req(p),
    post: (p, f = {}, h = {}) => b.req(p, { method: 'POST', body: new URLSearchParams({ _csrf: b.csrf, ...f }), headers: { referer: s.base + p, ...h } }),
    form(p, f = {}, files = []) { const d = new FormData(); for (const [k, v] of Object.entries({ _csrf: b.csrf, ...f })) for (const x of [].concat(v)) d.append(k, x); for (const [k, name, data] of files) d.append(k, new Blob([data]), name); return b.req(p, { method: 'POST', body: d }); },
    async add(v, qty = 1) { return b.post('/bag/add', { variant: v, qty }, { accept: 'application/json' }); },
    async details(f = {}) { return b.post('/checkout', { name: 'Test Buyer', email: TEST_TO, method_id: 'pickup', ...f }); },
    // Presses Pay on the review page; returns the order token.
    async place() { const r = await b.get('/checkout/review'), g = (n) => new RegExp(`name="${n}" value="([^"]+)"`).exec(r.text)?.[1]; b.last = { total: g('total'), key: g('key') }; const x = await b.post('/checkout/pay', b.last); return { ...x, token: /\/(?:pay|order)\/(.+)$/.exec(x.to || '')?.[1] }; },
  };
  return b;
}
const photo = (c = '#884488') => sharp({ create: { width: 900, height: 1100, channels: 3, background: c } }).jpeg().toBuffer();
async function staff(s, role = 'owner', email = 'flo@example.com') { const b = browser(s), { link } = s.app.auth.invite({ role, email, name: 'Flo Test' }); await b.post(new URL(link).pathname, { password: 'purple table umbrella song', again: 'purple table umbrella song' }); await b.get('/admin/account'); return b; }
let n = 0;
function product(s, { title = `Item ${++n}`, price = '12.00', count = 1, status = 'published', track = '1', variants } = {}) {
  const c = s.app.catalog, id = c.save(null, { title, description: 'd', variants: variants || [{ price, count: String(count), track }], category_id: 0 }, null);
  s.db.prepare('UPDATE products SET status=?, published_at=1 WHERE id=?').run(status, id); const p = c.byId(id); return { id, slug: p.slug, v: p.variants[0].id, vs: p.variants.map((x) => x.id) };
}
const stock = (s, v) => s.db.prepare('SELECT on_hand, reserved FROM variants WHERE id=?').get(v);
const order = (s, t) => s.app.orders.byToken(t);
const practiceId = (s, t) => s.app.orders.payment(order(s, t).id).checkout_id;
module.exports = { start, browser, staff, product, stock, order, practiceId, photo, TEST_TO };
