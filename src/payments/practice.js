// A pretend payment company, for trying the store before a real one is connected. Loaded only when APP_ENV=sandbox.
// It behaves like the real ones: its own records, signed webhooks, refunds. No card details are ever asked for.
'use strict';
const crypto = require('node:crypto');
const { token, now, safeEqual, UserError } = require('../util');

function create({ db, cfg }) {
  const key = crypto.createHmac('sha256', cfg.secret).update('practice-webhooks').digest();
  const get = db.prepare('SELECT * FROM practice_checkouts WHERE id=?');
  const refundInfo = (r) => ({ id: r.id, amountCents: r.amount_cents, status: r.status, reference: r.reference });
  const sign = (raw) => crypto.createHmac('sha256', key).update(raw).digest('hex');
  return {
    name: 'practice', configured: () => true, webhookReady: () => true, accountId: () => 'practice', get: (id) => get.get(id), sign,
    async createCheckout({ order, items, returnUrl, cancelUrl }) {
      const id = `pc_${token(18)}`;
      db.prepare('INSERT INTO practice_checkouts (id,amount_cents,currency,return_url,cancel_url,summary,created_at) VALUES (?,?,?,?,?,?,?)').run(id, order.total_cents, order.currency, returnUrl, cancelUrl, items.map((i) => `${i.qty} × ${i.title}`).join(', '), now());
      return { checkoutId: id, url: `${cfg.baseUrl}/practice-pay/${id}` };
    },
    async lookup(p) { const c = get.get(p.checkout_id); return c.state === 'paid' ? { state: 'paid', paymentId: c.payment_id, amountCents: c.amount_cents, currency: c.currency } : { state: c.state }; },
    async close(p) { db.prepare("UPDATE practice_checkouts SET state='closed' WHERE id=? AND state='open'").run(p.checkout_id); },
    pay(id) { return db.prepare("UPDATE practice_checkouts SET state='paid', payment_id=? WHERE id=? AND state='open'").run(`pp_${token(12)}`, id).changes === 1; },
    async refund(p, { amountCents, idempotencyKey, reference }) {
      db.prepare('INSERT OR IGNORE INTO practice_refunds (id,request_key,payment_id,amount_cents,reference) VALUES (?,?,?,?,?)').run(`pr_${token(12)}`, idempotencyKey, p.payment_id, amountCents, reference);
      return refundInfo(db.prepare('SELECT * FROM practice_refunds WHERE request_key=?').get(idempotencyKey));
    },
    async lookupRefund(p, id) { return refundInfo(db.prepare('SELECT * FROM practice_refunds WHERE id=?').get(id)); },
    event: (type, fields) => { const raw = JSON.stringify({ id: `pe_${token(12)}`, type, ...fields }); return { raw, signature: sign(raw) }; },
    async parseEvent(raw, headers) {
      if (!safeEqual(headers['x-practice-signature'] || '', sign(raw))) throw new UserError('bad signature', 400);
      const e = JSON.parse(raw); return { id: e.id, type: e.type, kind: e.type.split('.')[0], checkoutId: e.checkout, refundId: e.refund, reference: e.checkout || e.refund || '', accountId: 'practice' };
    },
  };
}
module.exports = { create };
