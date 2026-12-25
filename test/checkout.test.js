'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { start, browser, staff, product, stock, order, practiceId, TEST_TO } = require('./helpers');
let s; test.beforeEach(async () => { s = await start(); }); test.afterEach(() => s.stop());
const ready = async (p, qty) => { const b = browser(s); await b.add(p.v, qty); await b.details(); return b; };
const events = () => s.db.prepare('SELECT COUNT(*) n FROM payment_events').get().n;
const mails = (kind) => s.db.prepare('SELECT * FROM notifications WHERE kind=?').all(kind);
const pay = (b, t, how = 'pay') => b.post(`/practice-pay/${practiceId(s, t)}`, { do: how });

test('one necklace, two customers paying at the same moment: one order, never two', async () => {
  const p = product(s, { title: 'Necklace', count: 1 }), many = await Promise.all(Array.from({ length: 8 }, () => ready(p)));
  const r = await Promise.all(many.map((b) => b.place())), won = r.filter((x) => x.token);
  assert.equal(won.length, 1); assert.deepEqual(stock(s, p.v), { on_hand: 1, reserved: 1 });
  const loser = many[r.findIndex((x) => !x.token)]; assert.match((await loser.get('/bag')).text, /just sold out|just bought/);
  const w = many[r.findIndex((x) => x.token)]; await pay(w, won[0].token);
  assert.equal(order(s, won[0].token).payment_status, 'paid'); assert.deepEqual(stock(s, p.v), { on_hand: 0, reserved: 0 });
  assert.match((await browser(s).get(`/shop/${p.slug}`)).text, /Sold out/); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM orders WHERE payment_status='paid'").get().n, 1);
});
test('event sale makes a stale bag unbuyable', async () => {
  const p = product(s, { count: 1 }), b = await ready(p), review = await b.get('/checkout/review'), flo = await staff(s);
  const key = /name="key" value="([^"]+)"/.exec(review.text)[1], total = /name="total" value="(\d+)"/.exec(review.text)[1];
  assert.equal((await flo.post('/admin/event', { variant: p.v, qty: 1, key: 'tap-1234567' })).status, 303); assert.equal(stock(s, p.v).on_hand, 0);
  const r = await b.post('/checkout/pay', { key, total }); assert.equal(r.to, '/bag'); assert.equal(s.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0);
  await flo.post('/admin/event', { variant: p.v, qty: 1, key: 'tap-1234567' }); assert.equal(stock(s, p.v).on_hand, 0);
  await flo.post('/admin/event/undo', { id: s.db.prepare("SELECT id FROM stock_movements WHERE kind='event_sale'").get().id }); assert.equal(stock(s, p.v).on_hand, 1);
});
test('event sale of an item held by an online checkout ends that checkout first, and loses to a finished payment', async () => {
  const p = product(s, { count: 1 }), b = await ready(p), { token } = await b.place(), flo = await staff(s);
  const hold = await flo.post('/admin/event', { variant: p.v, qty: 1, key: 'tap-abcdefgh' }); assert.equal(hold.status, 409); assert.match(hold.text, /someone’s online checkout/);
  await flo.post('/admin/event', { variant: p.v, qty: 1, key: 'tap-abcdefgh', force: 1 }); assert.equal(order(s, token).status, 'expired'); assert.deepEqual(stock(s, p.v), { on_hand: 0, reserved: 0 });
  await pay(b, token); assert.equal(order(s, token).payment_status, 'unpaid');
  const q = product(s, { count: 1 }), c = await ready(q), t2 = (await c.place()).token; await pay(c, t2, 'slow');
  await flo.post('/admin/event', { variant: q.v, qty: 1, key: 'tap-ijklmnop', force: 1 }); assert.equal(order(s, t2).payment_status, 'paid'); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE kind='event_sale' AND variant_id=?").get(q.v).n, 0);
});
test('decline keeps the order open and unpaid; a second try can pay', async () => {
  const p = product(s), b = await ready(p), { token } = await b.place(); await pay(b, token, 'decline'); assert.equal(order(s, token).payment_status, 'unpaid'); assert.equal(stock(s, p.v).reserved, 1);
  await pay(b, token); assert.equal(order(s, token).payment_status, 'paid');
});
test('a browser redirect alone never marks an order paid', async () => {
  const p = product(s), b = await ready(p), { token } = await b.place(); await b.get(`/checkout/return/${token}`); await b.get(`/order/${token}?from=pay`); await b.get(`/order/${token}/status`);
  assert.equal(order(s, token).payment_status, 'unpaid'); assert.equal(mails('order_confirmation').length, 0);
});
test('abandoned checkout gives the stock back; leaving the payment page does too', async () => {
  const p = product(s), b = await ready(p), { token } = await b.place(); s.db.prepare('UPDATE orders SET expires_at=1 WHERE token=?').run(token); await s.app.tick(); await s.app.tick();
  assert.equal(order(s, token).status, 'expired'); assert.deepEqual(stock(s, p.v), { on_hand: 1, reserved: 0 });
  const t2 = (await b.place()).token; assert.notEqual(t2, token); await b.get(`/checkout/cancel/${t2}`); assert.deepEqual(stock(s, p.v), { on_hand: 1, reserved: 0 });
});
test('pressing Pay twice makes one order', async () => {
  const p = product(s, { count: 5 }), b = await ready(p), r = await b.place(), [x, y] = await Promise.all([b.post('/checkout/pay', b.last), b.post('/checkout/pay', b.last)]);
  assert.equal(x.to, r.to); assert.equal(y.to, r.to); assert.equal(stock(s, p.v).reserved, 1);
});
test('duplicate and forged webhooks', async () => {
  const p = product(s), b = await ready(p), { token } = await b.place(), id = practiceId(s, token), P = s.app.payments.get('practice'); P.pay(id); const e = P.event('payment.paid', { checkout: id });
  const hook = (sig) => fetch(`${s.base}/webhooks/practice`, { method: 'POST', body: e.raw, headers: { 'x-practice-signature': sig } });
  assert.equal((await hook('0'.repeat(64))).status, 400); assert.equal(order(s, token).payment_status, 'unpaid');
  const rs = await Promise.all([hook(e.signature), hook(e.signature), hook(e.signature)]); assert.ok(rs.every((r) => r.status === 200)); await hook(e.signature);
  assert.equal(events(), 1); assert.equal(stock(s, p.v).on_hand, 0); assert.equal(mails('order_confirmation').length, 1); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM stock_movements WHERE kind='online_sale'").get().n, 1);
});
test('a late payment for an item that has since sold is flagged, not hidden, and stock never goes negative', async () => {
  s.app.settings.set('contact', { notify_email: 'flo@example.com' });
  const p = product(s), b = await ready(p), { token } = await b.place(), o = order(s, token), pay1 = s.app.orders.payment(o.id);
  s.db.prepare("UPDATE orders SET status='expired', closed_at=? WHERE id=?").run(Date.now(), o.id); s.app.orders.tx(() => s.app.stock.release(o.id)); s.app.orders.tx(() => s.app.stock.eventSale(p.v, 1, { requestKey: 'x' }));
  s.app.payments.get('practice').pay(pay1.checkout_id); await s.app.orders.reconcile(pay1); const n = order(s, token);
  assert.equal(n.payment_status, 'paid'); assert.equal(n.attention, 'oversold'); assert.equal(stock(s, p.v).on_hand, 0); assert.match(mails('payment_issue')[0].subject, /Action needed/);
  const flo = await staff(s); assert.match((await flo.get('/admin')).text, /Needs your attention/); await flo.post(`/admin/orders/${o.id}/fulfill`, { step: 'ready' }); assert.equal(order(s, token).fulfillment_status, 'unfulfilled');
});
test('drafts and archived items cannot be seen or bought through known addresses, even from an old bag', async () => {
  for (const status of ['draft', 'archived']) {
    const p = product(s, { count: 5 }), b = await ready(p), review = await b.get('/checkout/review'), key = /name="key" value="([^"]+)"/.exec(review.text)[1], total = /name="total" value="(\d+)"/.exec(review.text)[1];
    s.db.prepare('UPDATE products SET status=? WHERE id=?').run(status, p.id);
    assert.equal((await browser(s).get(`/shop/${p.slug}`)).status, 404); assert.equal((await browser(s).add(p.v)).status, 409); assert.doesNotMatch((await browser(s).get('/sitemap.xml')).text, new RegExp(p.slug));
    await b.post('/checkout/pay', { key, total }); assert.equal(s.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0); assert.match((await b.get('/bag')).text, /no longer available/);
  }
});
test('prices come from the server: a changed total or price stops the order', async () => {
  const p = product(s, { count: 5 }), b = await ready(p), r = await b.get('/checkout/review'), key = /name="key" value="([^"]+)"/.exec(r.text)[1];
  await b.post('/checkout/pay', { key, total: '1' }); assert.equal(s.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0);
  s.db.prepare('UPDATE variants SET price_cents=9900 WHERE id=?').run(p.v); await b.post('/checkout/pay', { key, total: '1200' }); assert.equal(s.db.prepare('SELECT COUNT(*) n FROM orders').get().n, 0);
});
test('shipping and tax follow the settings exactly, and the order keeps them', async () => {
  s.app.settings.set('fulfillment', { ship: true, methods: [{ label: 'Mail', price: 600, free_over: 5000 }], exclude_states: 'AK, HI' }); s.app.settings.set('tax', { mode: 'rates', rates: [{ state: 'CA', rate: 7.75 }], tax_shipping: true });
  const p = product(s, { count: 9, price: '12.00' }), b = browser(s), addr = { method_id: 'ship0', line1: '1 Test St', city: 'San Diego', state: 'CA', zip: '92101' }; await b.add(p.v);
  assert.match((await b.details({ ...addr, state: 'HI' })).text, /do not ship to HI/); assert.equal((await b.details({ ...addr, zip: 'x' })).status, 422); await b.details(addr);
  const { token } = await b.place(), o = order(s, token); assert.deepEqual([o.subtotal_cents, o.shipping_cents, o.tax_cents, o.total_cents], [1200, 600, 140, 1940]);
  s.app.catalog.setStatus(p.id, 'archived'); s.db.prepare("UPDATE products SET title='Renamed'").run(); assert.match((await b.get(`/order/${token}`)).text, /1 × Item/);
});
test('refunds: partial, full, too much, repeated, failed; stock goes back only when asked and only once', async () => {
  const p = product(s, { count: 3, price: '10.00' }), b = await ready(p, 2), { token } = await b.place(); await pay(b, token); const o = order(s, token), item = s.app.orders.items(o.id)[0], flo = await staff(s), url = `/admin/orders/${o.id}/refund`;
  const key = /name="key" value="([^"]+)"/.exec((await flo.get(url)).text)[1]; assert.equal(stock(s, p.v).on_hand, 1);
  await Promise.all([1, 2].map(() => flo.post(url, { key, amount: '5.00', [`restock_${item.id}`]: '1' }))); assert.equal(s.app.orders.refundedCents(o.id), 500); assert.equal(stock(s, p.v).on_hand, 2); assert.equal(order(s, token).payment_status, 'partially_refunded');
  await flo.post(url, { key: 'another-long-key-1', amount: '15.01' }); assert.equal(s.app.orders.refundedCents(o.id), 500);
  await flo.post(url, { key: 'another-long-key-2', amount: '15.00', cancel: '1', [`restock_${item.id}`]: '1' }); const n = order(s, token); assert.equal(n.payment_status, 'refunded'); assert.equal(n.status, 'cancelled'); assert.equal(stock(s, p.v).on_hand, 3); assert.equal(mails('refund').length, 2);
});
test('untracked items sell without limits only when that is chosen on purpose', async () => { const p = product(s, { track: '0', count: '' }), b = await ready(p, 9), { token } = await b.place(); await pay(b, token); assert.equal(order(s, token).payment_status, 'paid'); assert.deepEqual(stock(s, p.v), { on_hand: 0, reserved: 0 }); assert.throws(() => s.app.orders.tx(() => s.app.stock.eventSale(p.v, 1, {})), /not counted/); });
test('emails: once each, retried after a failure, kept back from addresses that are not approved', async () => {
  await s.stop(); let fail = true; const sent = []; s = await start({ transport: { sendMail: async (m) => { if (fail) throw new Error('mail server down'); sent.push(m); } } }); s.app.settings.set('contact', { notify_email: 'flo@example.com', low_stock_emails: true });
  const p = product(s, { variants: [{ price: '5', count: '1', track: '1', low: '0' }] }), b = await ready(p), { token } = await b.place(); await pay(b, token); await s.app.mail.flush(); assert.equal(sent.length, 0); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM notifications WHERE status='queued' AND attempts=1").get().n, 3);
  fail = false; s.db.prepare('UPDATE notifications SET next_at=0').run(); await s.app.mail.flush(); await s.app.mail.flush(); assert.deepEqual(sent.map((m) => m.to).sort(), [TEST_TO, 'flo@example.com', 'flo@example.com']);
  s.app.mail.enqueue({ key: 'z', kind: 't', to: 'stranger@example.org', subject: 's', body: 'b' }); await s.app.mail.flush(); assert.equal(sent.length, 3); assert.equal(s.db.prepare("SELECT status FROM notifications WHERE dedupe_key='z'").get().status, 'held');
});
test('emails really arrive over SMTP', async () => {
  const net = require('node:net'); let data = ''; const srv = net.createServer((c) => { let body = false; c.write('220 t\r\n'); c.on('data', (d) => { const t = d.toString(); if (body) { data += t; if (/\r\n\.\r\n$/.test(data)) { body = false; c.write('250 ok\r\n'); } return; } if (/^EHLO/i.test(t)) c.write('250 t\r\n'); else if (/^DATA/i.test(t)) { body = true; c.write('354 go\r\n'); } else if (/^QUIT/i.test(t)) c.end('221 bye\r\n'); else c.write('250 ok\r\n'); }); c.on('error', () => {}); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const { createMail } = require('../src/mail'), m = createMail(s.db, { ...s.cfg, smtp: { host: '127.0.0.1', port: srv.address().port, secure: false } }, s.app.settings);
  m.enqueue({ key: 'smtp', kind: 't', to: TEST_TO, subject: 'Hello Flo', body: 'It works' }); assert.equal(await m.flush(), 1); srv.close(); assert.match(data, /Subject: \[TEST\] Hello Flo/); assert.match(data, /It works/);
});
test('pickup and shipping steps email the customer once', async () => {
  const p = product(s), b = await ready(p), { token } = await b.place(); await pay(b, token); const o = order(s, token), flo = await staff(s), u = `/admin/orders/${o.id}/fulfill`; await flo.post(u, { step: 'ready' }); await flo.post(u, { step: 'ready' }); await flo.post(u, { step: 'picked_up' }); assert.equal(order(s, token).status, 'completed'); assert.equal(mails('ready_for_pickup').length, 1);
});
