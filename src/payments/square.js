// Square: hosted payment links on Flo's own Square account (OAuth, code flow).
// Docs read 2026-12-25: developer.squareup.com/docs/oauth-api/*, /checkout-api/*, /webhooks/*, /payments-api/refund-payments.
//  * Payment links have no documented expiry, so ours are deleted when the hold ends.
//  * Bank transfers are on by default and settle days later, so only cards and wallets are accepted.
'use strict';
const { SquareClient, SquareEnvironment, WebhooksHelper } = require('square');
const { now, UserError } = require('../util');
const SCOPES = ['MERCHANT_PROFILE_READ', 'ORDERS_READ', 'ORDERS_WRITE', 'PAYMENTS_READ', 'PAYMENTS_WRITE'];
const HOST = { live: 'https://connect.squareup.com', sandbox: 'https://connect.squareupsandbox.com' };

function create({ cfg, store, log, clientFor }) {
  const environment = cfg.mode === 'live' ? SquareEnvironment.Production : SquareEnvironment.Sandbox;
  const make = clientFor || ((token) => new SquareClient({ token, environment, version: '2026-12-16', timeoutInSeconds: 20, maxRetries: 2 }));
  const api = () => { const t = store.secret('square'); if (!t) throw new UserError('Square is not connected.', 503); return make(t.access); };
  const cents = (m) => Number(m?.amount ?? 0);
  const refundInfo = (r) => ({ id: r.id, amountCents: cents(r.amountMoney), status: r.status === 'COMPLETED' ? 'succeeded' : ['REJECTED', 'FAILED'].includes(r.status) ? 'failed' : 'pending' });
  const money = (c, currency) => ({ amount: BigInt(c), currency });
  return {
    name: 'square',
    configured: () => !!(clientFor || (cfg.square.appId && cfg.square.appSecret)), webhookReady: () => !!cfg.square.webhookKey,
    accountId: () => store.row('square')?.account_id || '',
    async createCheckout({ order, items, returnUrl, idempotencyKey }) {
      const line = (name, c, qty = 1) => ({ name: name.slice(0, 500), quantity: String(qty), basePriceMoney: money(c, order.currency) });
      const lineItems = items.map((i) => line(i.title + (i.variant_label ? ` (${i.variant_label})` : ''), i.unit_cents, i.qty));
      if (order.shipping_cents) lineItems.push(line(order.method_label, order.shipping_cents));
      if (order.tax_cents) lineItems.push(line(order.tax_label || 'Sales tax', order.tax_cents));
      const r = await api().checkout.paymentLinks.create({
        idempotencyKey, order: { locationId: store.row('square').location_id, referenceId: order.number, lineItems },
        checkoutOptions: { redirectUrl: returnUrl, allowTipping: false, askForShippingAddress: false, enableCoupon: false, acceptedPaymentMethods: { applePay: true, googlePay: true, cashAppPay: false, afterpayClearpay: false, bankAccount: false } },
        prePopulatedData: { buyerEmail: order.email }, paymentNote: `Order ${order.number}`,
      });
      const l = r.paymentLink; if (!l?.id || !l.orderId || !l.url) throw new Error('Square did not return a payment link');
      return { checkoutId: l.id, providerOrderId: l.orderId, url: l.url };
    },
    async lookup(p) {
      const c = api(), o = (await c.orders.get({ orderId: p.provider_order_id })).order;
      for (const t of o?.tenders || []) {
        const id = t.paymentId || t.id; if (!id) continue; const x = (await c.payments.get({ paymentId: id })).payment;
        if (x?.status === 'COMPLETED') return { state: 'paid', paymentId: x.id, amountCents: cents(x.amountMoney), currency: x.amountMoney.currency };
        if (['APPROVED', 'PENDING'].includes(x?.status)) return { state: 'processing' };
      }
      return { state: o?.state === 'CANCELED' ? 'closed' : 'open' };
    },
    async close(p) { try { await api().checkout.paymentLinks.delete({ id: p.checkout_id }); } catch (e) { if (![400, 404].includes(e.statusCode)) throw e; /* already used or deleted: the look-up decides */ } },
    async refund(p, { amountCents, currency, reason, idempotencyKey }) {
      try { return refundInfo((await api().refunds.refundPayment({ idempotencyKey, paymentId: p.payment_id, amountMoney: money(amountCents, currency), reason: (reason || 'Refund').slice(0, 190) })).refund); }
      catch (e) { if ([400, 403, 404, 422].includes(e.statusCode)) { e.definite = true; e.message = e.errors?.[0]?.detail || 'Square refused the refund'; } throw e; }
    },
    async lookupRefund(p, id) { return refundInfo((await api().refunds.get({ refundId: id })).refund); },
    async parseEvent(raw, headers) {
      if (!cfg.square.webhookKey) throw new UserError('not configured', 503);
      const ok = await WebhooksHelper.verifySignature({ requestBody: raw.toString('utf8'), signatureHeader: String(headers['x-square-hmacsha256-signature'] || ''), signatureKey: cfg.square.webhookKey, notificationUrl: `${cfg.baseUrl}/webhooks/square` }).catch(() => false);
      if (!ok) throw new UserError('bad signature', 400);
      const e = JSON.parse(raw), base = { id: e.event_id, type: e.type, accountId: e.merchant_id || '', reference: e.data?.id || '' };
      if (e.type?.startsWith('payment.')) return { ...base, kind: 'payment', providerOrderId: e.data.object.payment.order_id };
      if (e.type?.startsWith('refund.')) return { ...base, kind: 'refund', refundId: e.data.object.refund.id, paymentId: e.data.object.refund.payment_id };
      if (e.type === 'oauth.authorization.revoked') return { ...base, kind: 'revoked' };
      return { ...base, kind: 'other' };
    },
    // Square uses the redirect address registered in its Developer Console.
    authorizeUrl: (state) => `${HOST[cfg.mode]}/oauth2/authorize?client_id=${encodeURIComponent(cfg.square.appId)}&scope=${SCOPES.join('+')}&session=false&state=${encodeURIComponent(state)}`,
    async connect(code) {
      const t = await make('').oAuth.obtainToken({ clientId: cfg.square.appId, clientSecret: cfg.square.appSecret, grantType: 'authorization_code', code });
      const places = (await make(t.accessToken).locations.list()).locations || [], place = places.find((l) => l.status === 'ACTIVE' && (l.capabilities || []).includes('CREDIT_CARD_PROCESSING')) || places.find((l) => l.status === 'ACTIVE');
      if (!place) throw new UserError('That Square account has no active location yet. Finish setting it up in Square, then connect again.');
      store.save('square', { accountId: t.merchantId, accountName: place.businessName || place.name || '', locationId: place.id, secret: { access: t.accessToken, refresh: t.refreshToken }, expiresAt: Date.parse(t.expiresAt) });
    },
    async disconnect() { const res = await fetch(`${HOST[cfg.mode]}/oauth2/revoke`, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: `Client ${cfg.square.appSecret}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: cfg.square.appId, merchant_id: this.accountId() }) }); if (!res.ok) throw new Error(`Square revoke answered ${res.status}`); },
    // Tokens last 30 days; Square recommends renewing at least every 7.
    async refreshIfDue() {
      const r = store.row('square'); if (r.refreshed_at > now() - 6 * 864e5) return; const s = store.secret('square');
      try { const t = await make('').oAuth.obtainToken({ clientId: cfg.square.appId, clientSecret: cfg.square.appSecret, grantType: 'refresh_token', refreshToken: s.refresh }); store.updateSecret('square', { access: t.accessToken, refresh: t.refreshToken || s.refresh }, Date.parse(t.expiresAt)); }
      catch (e) { log.error('square-refresh', e); }
    },
  };
}
module.exports = { create };
