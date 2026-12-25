// Stripe and Square adapters against stand-in clients, with real signature checks. Real sandbox accounts are a separate, manual check (docs/PAYMENTS.md).
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const Stripe = require('stripe');
const { start, browser, staff, product, stock, order } = require('./helpers');
const post = (s, name, body, headers) => fetch(`${s.base}/webhooks/${name}`, { method: 'POST', body, headers });
async function buy(s) { const p = product(s, { price: '12.00' }), b = browser(s); await b.add(p.v); await b.details(); const { token } = await b.place(); return { p, b, token }; }

test('Stripe: connect, pay by signed webhook, refund, other accounts ignored', async () => {
  const calls = [], sessions = {}, refunds = {};
  const client = {
    checkout: { sessions: { create: async (x, o) => { calls.push(['create', x, o]); const id = `cs_test_${calls.length}`; sessions[id] = { id, url: `https://checkout.stripe.com/${id}`, status: 'open', payment_status: 'unpaid', currency: 'usd', amount_total: x.line_items.reduce((a, l) => a + l.quantity * l.price_data.unit_amount, 0) }; return sessions[id]; }, retrieve: async (id) => sessions[id], expire: async (id) => { sessions[id].status = 'expired'; } } },
    refunds: { create: async (x, o) => { calls.push(['refund', x, o]); refunds.re_1 = { id: 're_1', amount: x.amount, status: 'pending', metadata: x.metadata }; return refunds.re_1; }, retrieve: async (id) => refunds[id] },
    oauth: { token: async () => ({ stripe_user_id: 'acct_flo', livemode: false }) }, accounts: { retrieve: async () => ({ business_profile: { name: 'Wonderflo test' } }) },
  };
  const s = await start({ env: { STRIPE_WEBHOOK_SECRET: 'whsec_test' }, payment: { stripe: { client } } });
  try {
    const flo = await staff(s), go = await flo.get('/admin/payments/stripe/start'), state = new URL(go.to).searchParams.get('state'); assert.match(go.to, /^https:\/\/connect\.stripe\.com\/oauth/);
    await flo.get('/admin/payments/stripe/callback?code=x&state=1.bad'); assert.equal(s.app.payments.state(), 'incomplete'); await flo.get(`/admin/payments/stripe/callback?code=x&state=${encodeURIComponent(state)}`); assert.equal(s.app.payments.state(), 'sandbox'); assert.match((await flo.get('/admin/payments')).text, /Connected for testing/);
    const { p, token, b } = await buy(s), [, x, o] = calls[0], cs = s.app.orders.payment(order(s, token).id).checkout_id; assert.equal(o.stripeAccount, 'acct_flo'); assert.ok(o.idempotencyKey); assert.ok(x.expires_at * 1000 - Date.now() > 30 * 60e3); assert.match((await b.get(`/checkout/pay/${token}`)).text, /checkout\.stripe\.com/);
    const send = (e, account = 'acct_flo') => { const raw = JSON.stringify({ object: 'event', livemode: false, account, ...e }); return post(s, 'stripe', raw, { 'stripe-signature': Stripe.webhooks.generateTestHeaderString({ payload: raw, secret: 'whsec_test' }) }); };
    await send({ id: 'e0', type: 'checkout.session.completed', data: { object: { id: cs } } }); assert.equal(order(s, token).payment_status, 'unpaid', 'the webhook text is not believed without the look-up');
    sessions[cs] = { ...sessions[cs], status: 'complete', payment_status: 'paid', payment_intent: 'pi_1' }; await send({ id: 'e1', type: 'checkout.session.completed', data: { object: { id: cs } } }, 'acct_other'); assert.equal(order(s, token).payment_status, 'unpaid');
    assert.equal((await post(s, 'stripe', '{}', { 'stripe-signature': 't=1,v1=00' })).status, 400); await send({ id: 'e2', type: 'checkout.session.completed', data: { object: { id: cs } } }); assert.equal(order(s, token).payment_status, 'paid'); assert.equal(stock(s, p.v).on_hand, 0);
    await flo.post(`/admin/orders/${order(s, token).id}/refund`, { key: 'refund-key-long-enough', amount: '12.00' }); assert.equal(calls.at(-1)[1].payment_intent, 'pi_1'); refunds.re_1.status = 'succeeded'; await send({ id: 'e3', type: 'refund.updated', data: { object: { id: 're_1', payment_intent: 'pi_1' } } }); await send({ id: 'e4', type: 'refund.updated', data: { object: { id: 're_1', payment_intent: 'pi_1' } } });
    assert.equal(s.db.prepare('SELECT status FROM refunds').get().status, 'succeeded'); assert.equal(s.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind='refund'").get().n, 1); await send({ id: 'e5', type: 'account.application.deauthorized', data: { object: { id: 'ca' } } }); assert.equal(s.app.payments.connected('stripe'), false);
  } finally { await s.stop(); }
});
test('Square: connect, pay by signed webhook, abandon, refund; the token is stored encrypted', async () => {
  const links = {}, pays = {}, made = []; let nr = 0;
  const clientFor = () => ({
    oAuth: { obtainToken: async () => ({ accessToken: 'SQ-ACCESS-SECRET', refreshToken: 'SQ-REFRESH-SECRET', merchantId: 'M1', expiresAt: new Date(Date.now() + 30 * 864e5).toISOString() }) }, locations: { list: async () => ({ locations: [{ id: 'L1', status: 'ACTIVE', name: 'Table', capabilities: ['CREDIT_CARD_PROCESSING'] }] }) },
    checkout: { paymentLinks: { create: async (x) => { made.push(x); const id = `pl${++nr}`; links[id] = { state: 'OPEN' }; return { paymentLink: { id, orderId: `o-${id}`, url: `https://sandbox.square.link/${id}` } }; }, delete: async ({ id }) => { links[id].state = 'CANCELED'; } } },
    orders: { get: async ({ orderId }) => ({ order: links[orderId.slice(2)] }) }, payments: { get: async ({ paymentId }) => ({ payment: pays[paymentId] }) }, refunds: { refundPayment: async (x) => { made.push(x); return { refund: { id: 'r1', status: 'COMPLETED', amountMoney: x.amountMoney } }; }, get: async () => ({ refund: { id: 'r1', status: 'COMPLETED', amountMoney: { amount: 1200n } } }) },
  });
  const s = await start({ env: { SQUARE_WEBHOOK_KEY: 'sqkey', SQUARE_APP_ID: 'sandbox-sq0idb-x', SQUARE_APP_SECRET: 'y' }, payment: { square: { clientFor } } });
  try {
    const flo = await staff(s), go = await flo.get('/admin/payments/square/start'); await flo.get(`/admin/payments/square/callback?code=x&state=${encodeURIComponent(new URL(go.to).searchParams.get('state'))}`); assert.equal(s.app.payments.active().name, 'square'); assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM payment_accounts').all()), /SQ-ACCESS|SQ-REFRESH/);
    const { p, token } = await buy(s), l = made[0]; assert.equal(l.checkoutOptions.acceptedPaymentMethods.bankAccount, false); assert.equal(l.order.lineItems[0].basePriceMoney.amount, 1200n);
    s.db.prepare('UPDATE orders SET expires_at=1').run(); await s.app.tick(); assert.equal(order(s, token).status, 'expired'); assert.equal(links.pl1.state, 'CANCELED'); assert.equal(stock(s, p.v).reserved, 0);
    const two = await buy(s), id = s.app.orders.payment(order(s, two.token).id).checkout_id; links[id].tenders = [{ id: 't', paymentId: 'p1' }]; pays.p1 = { id: 'p1', status: 'COMPLETED', amountMoney: { amount: 1200n, currency: 'USD' } };
    const raw = JSON.stringify({ event_id: 'sq1', merchant_id: 'M1', type: 'payment.updated', data: { id: 'p1', object: { payment: { order_id: `o-${id}` } } } }), sig = crypto.createHmac('sha256', 'sqkey').update(`${s.cfg.baseUrl}/webhooks/square${raw}`).digest('base64');
    assert.equal((await post(s, 'square', raw, { 'x-square-hmacsha256-signature': 'bad' })).status, 400); assert.equal((await post(s, 'square', raw, { 'x-square-hmacsha256-signature': sig })).status, 200); assert.equal(order(s, two.token).payment_status, 'paid');
    await flo.post(`/admin/orders/${order(s, two.token).id}/refund`, { key: 'refund-key-long-enough', amount: '12.00' }); assert.equal(order(s, two.token).payment_status, 'refunded'); assert.ok(made.at(-1).idempotencyKey.length <= 45);
  } finally { await s.stop(); }
});
test('payment page cannot be opened: no charge, stock returned; wrong amount is flagged', async () => {
  const s = await start(), P = s.app.payments.get('practice'), real = P.createCheckout;
  try {
    P.createCheckout = async () => { throw new Error('timeout'); }; const p = product(s), b = browser(s); await b.add(p.v); await b.details(); const r = await b.place(); assert.equal(r.status, 502); assert.deepEqual(stock(s, p.v), { on_hand: 1, reserved: 0 });
    P.createCheckout = real; const { token } = await b.place(), pay = s.app.orders.payment(order(s, token).id); P.pay(pay.checkout_id); s.db.prepare('UPDATE practice_checkouts SET amount_cents=1').run(); await s.app.orders.reconcile(pay); assert.equal(order(s, token).payment_status, 'unpaid'); assert.equal(order(s, token).attention, 'amount');
    const lk = P.lookup; P.lookup = async () => { throw new Error('down'); }; s.db.prepare('UPDATE orders SET attention=NULL, expires_at=1').run(); await s.app.tick(); assert.equal(stock(s, p.v).reserved, 1, 'stock stays on hold while the answer is unknown'); P.lookup = lk;
  } finally { await s.stop(); }
});
