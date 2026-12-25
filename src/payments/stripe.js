// Stripe: hosted Checkout on Flo's own Stripe account (direct charges through Connect).
// Docs read 2026-12-25: docs.stripe.com/connect/oauth-reference, /connect/direct-charges, /api/checkout/sessions, /webhooks, /api/refunds.
// OAuth is the documented way to attach a merchant's EXISTING account; Stripe marks it "not recommended for new platforms",
// so confirm it can be switched on in the platform's Dashboard (docs/PAYMENTS.md).
'use strict';
const Stripe = require('stripe');
const { UserError } = require('../util');

function create({ cfg, store, client }) {
  const API = '2026-12-16.endive';
  let sdk = client; const s = () => (sdk ||= new Stripe(cfg.stripe.secretKey, { apiVersion: API, maxNetworkRetries: 2, timeout: 20000 }));
  const on = (p) => ({ stripeAccount: p.account_id });
  const live = cfg.mode === 'live';
  const refundInfo = (r) => ({ id: r.id, amountCents: r.amount, status: r.status === 'succeeded' ? 'succeeded' : ['failed', 'canceled'].includes(r.status) ? 'failed' : 'pending', reference: r.metadata?.refund_ref || '' });
  return {
    name: 'stripe',
    configured: () => !!(client || (cfg.stripe.secretKey && cfg.stripe.clientId)), webhookReady: () => !!cfg.stripe.webhookSecret,
    accountId: () => store.row('stripe')?.account_id || '',
    async createCheckout({ order, items, returnUrl, cancelUrl, idempotencyKey }) {
      const line = (name, cents, quantity = 1) => ({ quantity, price_data: { currency: order.currency.toLowerCase(), unit_amount: cents, product_data: { name } } });
      const line_items = items.map((i) => line(i.title + (i.variant_label ? ` (${i.variant_label})` : ''), i.unit_cents, i.qty));
      if (order.shipping_cents) line_items.push(line(order.method_label, order.shipping_cents));
      if (order.tax_cents) line_items.push(line(order.tax_label || 'Sales tax', order.tax_cents));
      const x = await s().checkout.sessions.create({
        mode: 'payment', payment_method_types: ['card'], line_items, customer_email: order.email, client_reference_id: order.number,
        success_url: returnUrl, cancel_url: cancelUrl, expires_at: Math.floor(order.created_at / 1000) + 31 * 60,
        metadata: { order: order.number }, payment_intent_data: { metadata: { order: order.number }, description: `Order ${order.number}` },
      }, { stripeAccount: this.accountId(), idempotencyKey });
      return { checkoutId: x.id, url: x.url };
    },
    async lookup(p) {
      const x = await s().checkout.sessions.retrieve(p.checkout_id, {}, on(p));
      const paymentId = typeof x.payment_intent === 'string' ? x.payment_intent : x.payment_intent?.id;
      if (x.payment_status === 'paid') return { state: 'paid', paymentId, amountCents: x.amount_total, currency: x.currency };
      return { state: x.status === 'expired' ? 'closed' : x.status === 'complete' ? 'processing' : 'open' };
    },
    async close(p) { try { await s().checkout.sessions.expire(p.checkout_id, {}, on(p)); } catch (e) { if (e.type !== 'StripeInvalidRequestError') throw e; /* already paid or expired: the look-up decides */ } },
    async refund(p, { amountCents, idempotencyKey, reference }) {
      try { return refundInfo(await s().refunds.create({ payment_intent: p.payment_id, amount: amountCents, reason: 'requested_by_customer', metadata: { refund_ref: reference } }, { ...on(p), idempotencyKey })); }
      catch (e) { if (['StripeInvalidRequestError', 'StripeCardError', 'StripePermissionError'].includes(e.type)) e.definite = true; throw e; }
    },
    async lookupRefund(p, id) { return refundInfo(await s().refunds.retrieve(id, {}, on(p))); },
    async parseEvent(raw, headers) {
      if (!cfg.stripe.webhookSecret) throw new UserError('not configured', 503);
      let e; try { e = Stripe.webhooks.constructEvent(raw, headers['stripe-signature'], cfg.stripe.webhookSecret); } catch { throw new UserError('bad signature', 400); }
      const o = e.data.object, base = { id: e.id, type: e.type, accountId: e.account || '', reference: o.id || '' };
      if (e.livemode !== live) return { ...base, kind: 'other-mode' };
      if (e.type.startsWith('checkout.session.')) return { ...base, kind: 'payment', checkoutId: o.id };
      if (e.type.startsWith('refund.')) return { ...base, kind: 'refund', refundId: o.id, paymentId: typeof o.payment_intent === 'string' ? o.payment_intent : o.payment_intent?.id };
      if (e.type === 'account.application.deauthorized') return { ...base, kind: 'revoked' };
      return { ...base, kind: 'other' };
    },
    authorizeUrl: (state, redirect) => `https://connect.stripe.com/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: cfg.stripe.clientId, scope: 'read_write', state, redirect_uri: redirect })}`,
    async connect(code) {
      const t = await s().oauth.token({ grant_type: 'authorization_code', code });
      if (!!t.livemode !== live) throw new UserError(live ? 'That is a test account. Please connect your live Stripe account.' : 'The sandbox can only connect a Stripe test account.');
      let name = ''; try { const a = await s().accounts.retrieve(t.stripe_user_id); name = a.business_profile?.name || a.settings?.dashboard?.display_name || a.email || ''; } catch { /* the name is only for display */ }
      store.save('stripe', { accountId: t.stripe_user_id, accountName: name });
    },
    async disconnect() { await s().oauth.deauthorize({ client_id: cfg.stripe.clientId, stripe_user_id: this.accountId() }); },
  };
}
module.exports = { create };
