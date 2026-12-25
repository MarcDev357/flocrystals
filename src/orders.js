// Checkout, payment settlement, refunds and fulfillment.
//
// Rules that keep money and stock honest:
//  * Prices, shipping and tax are always worked out here, never taken from the browser.
//  * Placing an order and holding its stock is one transaction. Not enough stock = no order.
//  * A webhook or a customer coming back only makes us ASK the payment company. Its answer decides.
//  * A hold ends only after the payment page is confirmed closed, so nobody can pay for released stock.
//  * If a payment still lands late and the item is gone, the order is flagged for a person. Nothing is hidden.
'use strict';
const { token, now, money, UserError } = require('./util');

function createOrders(db, cfg, { settings, catalog, cart, stock, mail, payments, log }) {
  const tx = (fn) => db.transaction(fn).immediate();
  const byId = db.prepare('SELECT * FROM orders WHERE id=?');
  const itemsOf = db.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id');
  const lastPayment = db.prepare('SELECT * FROM payments WHERE order_id=? ORDER BY id DESC LIMIT 1');
  const note = (orderId, text, userId = null) => db.prepare('INSERT INTO order_events (order_id,text,user_id,created_at) VALUES (?,?,?,?)').run(orderId, text, userId, now());
  const adminLink = (o) => `${cfg.baseUrl}/admin/orders/${o.id}`;
  const customerLink = (o) => `${cfg.baseUrl}/order/${o.token}`;
  const storeName = () => { const s = settings.get('store'); return [s.name, s.tagline].filter(Boolean).join(' '); };
  const contactLine = () => { const c = settings.get('contact'); const w = [c.email, c.phone].filter(Boolean).join(' or '); return w ? `Questions? Reach us at ${w}.` : ''; };
  const itemLines = (o) => itemsOf.all(o.id).map((i) => `  ${i.qty} x ${i.title}${i.variant_label ? ` (${i.variant_label})` : ''}  ${money(i.unit_cents * i.qty, o.currency)}`).join('\n');
  const totals = (o) => [`Subtotal: ${money(o.subtotal_cents, o.currency)}`, `${o.method_label}: ${o.shipping_cents ? money(o.shipping_cents, o.currency) : 'Free'}`, o.tax_cents ? `${o.tax_label || 'Tax'}: ${money(o.tax_cents, o.currency)}` : '', `Total: ${money(o.total_cents, o.currency)}`].filter(Boolean).join('\n');
  const addressText = (o) => { const a = o.address && JSON.parse(o.address); return a ? [o.name, a.line1, a.line2, `${a.city}, ${a.state} ${a.zip}`].filter(Boolean).join('\n') : ''; };
  const customer = (o, kind, key, subject, body) => mail.enqueue({ key: `${kind}:${o.id}${key}`, kind, orderId: o.id, to: o.email, subject, body: `${body}\n\n${contactLine()}\n${storeName()}\n`.replace(/\n{3,}/g, '\n\n') });
  const owner = (o, kind, key, subject, body) => mail.owner({ key: `${kind}:${o.id}${key}`, kind, orderId: o.id, subject, body: `${body}\n\nOpen the order:\n${adminLink(o)}\n` });

  // ---- choices at checkout -------------------------------------------------
  // In the sandbox, a store that has not chosen pickup, shipping or tax yet gets clearly named practice options.
  function methods(subtotal, lines) {
    const f = settings.get('fulfillment'), out = [];
    if (f.pickup) out.push({ id: 'pickup', method: 'pickup', label: f.pickup_label || 'Pickup', price: 0, details: f.pickup_details });
    if (f.ship && !lines.some((l) => l.pickup_only)) (f.methods || []).forEach((m, i) => out.push({ id: `ship${i}`, method: 'ship', label: m.label, price: m.free_over && subtotal >= m.free_over ? 0 : m.price, details: i === 0 ? f.ship_details : '' }));
    if (!out.length && cfg.sandbox && !f.pickup && !(f.ship && (f.methods || []).length)) out.push({ id: 'pickup', method: 'pickup', label: 'Practice pickup (test store only)', price: 0, details: 'Flo has not set up pickup or shipping yet.', practice: true });
    return out;
  }
  const taxReady = () => cfg.sandbox || ['none', 'rates'].includes(settings.get('tax').mode);
  function taxFor(subtotal, shipping, method, state) {
    const t = settings.get('tax'); if (t.mode !== 'rates') return { cents: 0, label: '' };
    const rate = method === 'pickup' ? Number(t.pickup_rate) || 0 : Number((t.rates || []).find((r) => r.state === state)?.rate) || 0;
    // Rates have at most 4 decimals, so whole-number arithmetic avoids rounding surprises.
    const cents = Math.round((subtotal + (t.tax_shipping ? shipping : 0)) * Math.round(rate * 10000) / 1000000);
    return { cents, label: rate ? `Sales tax (${rate}%)` : 'Sales tax' };
  }
  function quote(c) {
    const lines = cart.lines(c), d = cart.details(c), subtotal = lines.reduce((a, l) => a + l.total, 0);
    const options = methods(subtotal, lines), chosen = d && options.find((m) => m.id === d.method_id);
    if (!chosen) return { lines, subtotal, options, details: d, chosen: null };
    const tax = taxFor(subtotal, chosen.price, chosen.method, d.address?.state);
    return { lines, subtotal, options, details: d, chosen, shipping: chosen.price, tax, total: subtotal + chosen.price + tax.cents, currency: settings.get('address').currency };
  }
  function canCheckout() {
    if (!payments.active()) return 'Online checkout is not open yet. Please contact us to buy.';
    if (!taxReady() || !methods(0, []).length) return 'Online checkout is not open yet. Please contact us to buy.';
    return '';
  }

  // ---- placing an order ----------------------------------------------------
  async function place(c, { seenTotal, requestKey }) {
    const closed = canCheckout(); if (closed) throw new UserError(closed, 503);
    const again = db.prepare('SELECT * FROM orders WHERE request_key=?').get(requestKey);
    if (again) return again;                                     // double click or browser retry
    // An earlier unfinished checkout from this same bag must not block its own customer.
    for (const old of db.prepare("SELECT * FROM orders WHERE cart_id=? AND status='pending'").all(c.id)) {
      const r = await close(old, 'Customer started checkout again');
      if (r === 'paid') return byId.get(old.id);
      if (r !== 'closed') throw new UserError('Your earlier payment is still being processed. Please wait a minute and try again.', 409);
    }
    const provider = payments.active();
    const o = tx(() => {
      const again2 = db.prepare('SELECT * FROM orders WHERE request_key=?').get(requestKey); if (again2) return again2;
      const q = quote(db.prepare('SELECT * FROM carts WHERE id=?').get(c.id));
      if (!q.lines.length) throw new UserError('Your bag is empty.', 409, { back: '/bag' });
      const bad = q.lines.find((l) => l.problem); if (bad) throw new UserError(`${bad.title}: ${bad.problem}`, 409, { back: '/bag' });
      if (!q.chosen) throw new UserError('Please choose how you would like to get your order.', 409, { back: '/checkout' });
      if (q.total !== seenTotal) throw new UserError('A price in your bag changed. Please check the new total before paying.', 409, { back: '/checkout/review' });
      const t = now(), n = db.prepare('SELECT COALESCE(MAX(id),0) m FROM orders').get().m + 1001, d = q.details;
      const id = db.prepare(`INSERT INTO orders (number,token,request_key,cart_id,mode,name,email,phone,note,method,method_label,address,currency,subtotal_cents,shipping_cents,tax_cents,tax_label,total_cents,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(`${cfg.livePayments ? 'WF' : 'TEST'}-${n}`, token(24), requestKey, c.id, cfg.mode, d.name, d.email, d.phone || '', d.note || '', q.chosen.method, q.chosen.label, q.chosen.method === 'ship' ? JSON.stringify(d.address) : null, q.currency, q.subtotal, q.shipping, q.tax.cents, q.tax.label, q.total, t, t + cfg.holdMinutes * 60e3).lastInsertRowid;
      for (const l of q.lines) {
        if (!stock.reserve(id, l.id, l.qty)) throw new UserError(`Sorry, ${l.title} was just bought by someone else. Your card was not charged.`, 409, { back: '/bag' });
        db.prepare('INSERT INTO order_items (order_id,variant_id,title,variant_label,sku,unit_cents,qty,tracked) VALUES (?,?,?,?,?,?,?,?)').run(id, l.id, l.title, l.label, l.sku || '', l.price, l.qty, l.track_stock);
      }
      note(id, 'Checkout started'); return byId.get(id);
    });
    const p = db.prepare('INSERT INTO payments (order_id,provider,mode,account_id,amount_cents,currency,created_at) VALUES (?,?,?,?,?,?,?)').run(o.id, provider.name, cfg.mode, provider.accountId(), o.total_cents, o.currency, now()).lastInsertRowid;
    try {
      const r = await provider.createCheckout({ order: o, items: itemsOf.all(o.id), returnUrl: `${cfg.baseUrl}/checkout/return/${o.token}`, cancelUrl: `${cfg.baseUrl}/checkout/cancel/${o.token}`, idempotencyKey: `wf-${cfg.mode}-pay-${p}-${o.created_at}` });
      db.prepare("UPDATE payments SET checkout_id=?, provider_order_id=?, url=?, status='open' WHERE id=?").run(r.checkoutId, r.providerOrderId || null, r.url, p);
    } catch (e) {
      // The page was never shown to the customer, so nobody can have paid on it.
      log.error('checkout', e);
      tx(() => { db.prepare("UPDATE payments SET status='failed' WHERE id=?").run(p); endPending(o.id, 'expired', 'The payment page could not be opened'); });
      throw new UserError('We could not open the payment page. You have not been charged. Please try again in a moment.', 502);
    }
    return byId.get(o.id);
  }

  // Inside a transaction: gives the stock back and closes an unpaid order. Safe to call twice.
  function endPending(orderId, status, why) {
    if (!db.prepare("UPDATE orders SET status=?, closed_at=? WHERE id=? AND status='pending'").run(status, now(), orderId).changes) return false;
    stock.release(orderId); note(orderId, why); return true;
  }

  // Inside a transaction: records a confirmed payment. Safe to call any number of times.
  function settle(orderId, p, info) {
    const o = byId.get(orderId);
    db.prepare("UPDATE payments SET status='paid', payment_id=COALESCE(?,payment_id), checked_at=? WHERE id=?").run(info.paymentId || null, now(), p.id);
    if (o.payment_status !== 'unpaid') return 'already';
    if (info.amountCents !== o.total_cents || info.currency.toUpperCase() !== o.currency) {
      if (!o.attention) { db.prepare("UPDATE orders SET attention='amount' WHERE id=?").run(o.id); note(o.id, `Payment of ${money(info.amountCents, info.currency)} does not match the order total`); owner(o, 'payment_issue', ':amount', `Check order ${o.number}: the payment does not match`, `The payment company reports ${money(info.amountCents, info.currency)} for an order of ${money(o.total_cents, o.currency)}. The order was not marked paid.`); }
      return 'mismatch';
    }
    let attention = null;
    if (o.status === 'pending') stock.sellHeld(o.id);
    else if (!stock.sellLate(o.id, itemsOf.all(o.id))) attention = 'oversold';
    db.prepare("UPDATE orders SET status='open', payment_status='paid', paid_at=?, attention=?, closed_at=NULL WHERE id=?").run(now(), attention, o.id);
    note(o.id, `Payment of ${money(o.total_cents, o.currency)} confirmed by ${payments.label(p.provider)}`);
    if (o.cart_id) cart.empty(o.cart_id);
    if (attention) {
      note(o.id, 'The payment arrived after the hold ended and the item had already sold');
      owner(o, 'payment_issue', ':oversold', `Action needed: ${o.number} was paid but the item is gone`, `A customer's payment arrived late, after the item had sold to someone else. Please contact ${o.name} (${o.email}) and refund the order, or offer something else.`);
      customer(o, 'order_received', '', `We received your payment, order ${o.number}`, `Hi ${o.name},\n\nWe received your payment for order ${o.number}. We need to check one item with you before we can confirm it, and we will be in touch soon.\n\n${itemLines(o)}\n\n${totals(o)}\n\nYour order page:\n${customerLink(o)}`);
    } else {
      owner(o, 'new_order', '', `New order ${o.number}: ${money(o.total_cents, o.currency)}`, `${o.name} placed an order.\n\n${itemLines(o)}\n\n${totals(o)}\n\n${o.method === 'ship' ? `Ship to:\n${addressText(o)}` : `Getting it by: ${o.method_label}`}${o.note ? `\n\nNote from the customer:\n${o.note}` : ''}`);
      const pick = settings.get('fulfillment').pickup_details;
      customer(o, 'order_confirmation', '', `Order ${o.number} is confirmed`, `Hi ${o.name},\n\nThank you for your order! Your payment went through.\n\nOrder ${o.number}\n${itemLines(o)}\n\n${totals(o)}\n\n${o.method === 'ship' ? `Shipping to:\n${addressText(o)}\n\nWe will email you when it is on its way.` : `${o.method_label}\n${pick ? `${pick}\n` : ''}\nWe will email you when it is ready.`}\n\nYour order page:\n${customerLink(o)}`);
    }
    return 'paid';
  }

  // Asks the payment company what happened and acts on the answer.
  async function reconcile(paymentRow) {
    const provider = payments.get(paymentRow.provider); if (!paymentRow.checkout_id) return 'failed';
    const info = await provider.lookup(paymentRow);
    return tx(() => {
      const p = db.prepare('SELECT * FROM payments WHERE id=?').get(paymentRow.id);
      if (info.state === 'paid') { const r = settle(p.order_id, p, info); return r === 'already' ? 'paid' : r; }
      db.prepare("UPDATE payments SET checked_at=?, status=CASE WHEN status='paid' THEN status WHEN ?='processing' THEN 'processing' WHEN ?='closed' THEN 'closed' ELSE 'open' END WHERE id=?").run(now(), info.state, info.state, p.id);
      if (info.state === 'closed') endPending(p.order_id, 'expired', 'Checkout ended without a payment');
      return info.state;
    });
  }

  // Ends an unpaid checkout: closes the payment page first, then releases the stock.
  async function close(o, why, status = 'expired') {
    const p = lastPayment.get(o.id);
    if (!p || !p.checkout_id) {
      if (p && p.status === 'created' && p.created_at > now() - 2 * 60e3) return 'busy';      // the page is being created this very moment
      tx(() => endPending(o.id, status, why)); return 'closed';
    }
    let state;
    try { await payments.get(p.provider).close(p); state = await reconcile(p); }
    catch (e) { log.error('close-checkout', e); state = 'unknown'; }
    if (state === 'closed' || state === 'failed') { tx(() => endPending(o.id, status, why)); return 'closed'; }
    if (state === 'paid') return 'paid';
    const tries = p.close_attempts + 1; db.prepare('UPDATE payments SET close_attempts=? WHERE id=?').run(tries, p.id);
    if (tries === 10) tx(() => { owner(o, 'payment_issue', ':stuck', `Check order ${o.number}: payment not confirmed`, 'We could not find out from the payment company whether this order was paid. The items stay on hold until we know. Please look the payment up in your payment account.'); db.prepare("UPDATE orders SET attention=COALESCE(attention,'stuck') WHERE id=?").run(o.id); });
    return state;
  }

  // ---- refunds ---------------------------------------------------------------
  const refundedCents = (orderId) => db.prepare("SELECT COALESCE(SUM(amount_cents),0) n FROM refunds WHERE order_id=? AND status!='failed'").get(orderId).n;
  function applyRefund(refundId, status, providerId) {       // inside a transaction
    const r = db.prepare('SELECT * FROM refunds WHERE id=?').get(refundId);
    if (r.status === 'failed' && status !== 'succeeded') return;
    if (r.status === 'succeeded' && status !== 'failed') return;
    if (r.status === 'pending' && status === 'pending') { db.prepare('UPDATE refunds SET checked_at=? WHERE id=?').run(now(), r.id); return; }
    db.prepare('UPDATE refunds SET status=?, provider_refund_id=COALESCE(?,provider_refund_id), checked_at=? WHERE id=?').run(status, providerId || null, now(), r.id);
    const o = byId.get(r.order_id), sum = refundedCents(o.id);
    db.prepare('UPDATE orders SET payment_status=? WHERE id=?').run(sum <= 0 ? 'paid' : sum >= o.total_cents ? 'refunded' : 'partially_refunded', o.id);
    if (status === 'failed') {
      note(o.id, `Refund of ${money(r.amount_cents, o.currency)} did not go through`);
      db.prepare("UPDATE orders SET attention='refund' WHERE id=?").run(o.id);
      owner(o, 'payment_issue', `:refund${r.id}`, `Refund problem on order ${o.number}`, `The refund of ${money(r.amount_cents, o.currency)} did not go through. Please check your payment account and try again.`); return;
    }
    if (!r.restocked) {        // exactly once, however many times we hear about this refund
      for (const x of JSON.parse(r.restock)) { const i = db.prepare('SELECT * FROM order_items WHERE id=? AND order_id=?').get(x.item, o.id); if (!i || !i.tracked || !i.variant_id) continue; const n = Math.min(x.qty, i.qty - i.restocked_qty); if (n > 0) { db.prepare('UPDATE order_items SET restocked_qty=restocked_qty+? WHERE id=?').run(n, i.id); stock.restock(i.variant_id, n, { orderId: o.id, userId: r.user_id }); } }
      db.prepare('UPDATE refunds SET restocked=1 WHERE id=?').run(r.id);
      note(o.id, `${r.external ? 'Refund made in the payment account' : 'Refund'}: ${money(r.amount_cents, o.currency)}`, r.user_id);
      if (['oversold', 'refund'].includes(byId.get(o.id).attention)) db.prepare('UPDATE orders SET attention=NULL WHERE id=?').run(o.id);
      const cancelled = byId.get(o.id).status === 'cancelled';
      customer(o, 'refund', `:${r.id}`, cancelled ? `Order ${o.number} was cancelled and refunded` : `A refund for order ${o.number}`, `Hi ${o.name},\n\n${cancelled ? `Your order ${o.number} was cancelled. ` : ''}We refunded ${money(r.amount_cents, o.currency)} to the card you paid with. Banks usually take several business days to show it.\n\nYour order page:\n${customerLink(o)}`);
    }
  }
  async function refund(orderId, { amount, reason, restock = [], requestKey, userId, cancel = false }) {
    const r = tx(() => {
      const seen = db.prepare('SELECT * FROM refunds WHERE request_key=?').get(requestKey); if (seen) return { ...seen, repeat: true };
      const o = byId.get(orderId); if (!o || o.payment_status === 'unpaid') throw new UserError('This order has no payment to refund.', 409);
      const left = o.total_cents - refundedCents(o.id);
      if (!Number.isInteger(amount) || amount < 1) throw new UserError('Enter an amount to refund.');
      if (amount > left) throw new UserError(`You can refund up to ${money(left, o.currency)}.`);
      if (cancel && o.fulfillment_status !== 'unfulfilled' && o.fulfillment_status !== 'ready') throw new UserError('This order has already gone out, so it cannot be cancelled. You can still refund it.', 409);
      const p = db.prepare("SELECT * FROM payments WHERE order_id=? AND status='paid'").get(o.id);
      const items = itemsOf.all(o.id), back = restock.filter((x) => Number.isInteger(x.qty) && x.qty > 0 && items.some((i) => i.id === x.item && x.qty <= i.qty - i.restocked_qty));
      const id = db.prepare('INSERT INTO refunds (order_id,payment_id,request_key,amount_cents,reason,restock,user_id,created_at) VALUES (?,?,?,?,?,?,?,?)').run(o.id, p.id, requestKey, amount, reason || '', JSON.stringify(back), userId, now()).lastInsertRowid;
      if (cancel) { db.prepare("UPDATE orders SET status='cancelled', closed_at=? WHERE id=?").run(now(), o.id); note(o.id, 'Order cancelled', userId); }
      return db.prepare('SELECT * FROM refunds WHERE id=?').get(id);
    });
    return r.repeat ? r.status : sendRefund(r);
  }
  // Uses the same key every time, so asking again after a lost answer can never refund twice.
  async function sendRefund(r) {
    const p = db.prepare('SELECT * FROM payments WHERE id=?').get(r.payment_id);
    try {
      const x = await payments.get(p.provider).refund(p, { amountCents: r.amount_cents, currency: p.currency, reason: r.reason, idempotencyKey: `wf-refund-${r.id}-${r.created_at}`.slice(0, 45), reference: String(r.id) });
      tx(() => applyRefund(r.id, x.status, x.id)); return x.status;
    } catch (e) {
      log.error('refund', e);
      if (e.definite) { tx(() => applyRefund(r.id, 'failed')); throw new UserError(`The refund was not accepted: ${e.message}`, 502); }
      db.prepare('UPDATE refunds SET checked_at=? WHERE id=?').run(now(), r.id); return 'requested';      // unknown: the job asks again
    }
  }
  // A refund the payment company told us about, whoever started it.
  function noticeRefund(p, x) {
    tx(() => {
      const known = db.prepare('SELECT id FROM refunds WHERE provider_refund_id=?').get(x.id)
        || (x.reference && db.prepare('SELECT id FROM refunds WHERE id=? AND payment_id=?').get(Number(x.reference), p.id))
        || db.prepare("SELECT id FROM refunds WHERE payment_id=? AND provider_refund_id IS NULL AND status='requested' AND amount_cents=?").get(p.id, x.amountCents);
      if (known) return applyRefund(known.id, x.status, x.id);
      if (x.status === 'failed') return;
      const id = db.prepare('INSERT INTO refunds (order_id,payment_id,request_key,provider_refund_id,amount_cents,external,created_at) VALUES (?,?,?,?,?,1,?)').run(p.order_id, p.id, `external:${x.id}`, x.id, x.amountCents, now()).lastInsertRowid;
      applyRefund(id, x.status, x.id);
      const o = byId.get(p.order_id); owner(o, 'payment_issue', `:ext${id}`, `Refund recorded on order ${o.number}`, `A refund of ${money(x.amountCents, o.currency)} was made in your payment account. Stock was not changed. If the item came back, add it in Inventory.`);
    });
  }

  // ---- fulfillment -------------------------------------------------------------
  function fulfill(id, step, { carrier = '', tracking = '', userId }) {
    return tx(() => {
      const o = byId.get(id); if (!o) throw new UserError('That order was not found.', 404);
      if (o.status !== 'open' || o.payment_status === 'unpaid') throw new UserError('Only paid, open orders can be updated.', 409);
      if (o.attention === 'oversold') throw new UserError('This order has an item that sold out. Refund it, or clear the alert first.', 409);
      const ok = { ready: ['pickup', ['unfulfilled']], picked_up: ['pickup', ['unfulfilled', 'ready']], shipped: ['ship', ['unfulfilled']], tracking: ['ship', ['shipped']] }[step];
      if (!ok || ok[0] !== o.method || !ok[1].includes(o.fulfillment_status)) throw new UserError('This order was already updated. Refresh the page to see the latest.', 409);
      if (step === 'ready') { db.prepare("UPDATE orders SET fulfillment_status='ready' WHERE id=?").run(id); note(id, 'Marked ready for pickup', userId); const d = settings.get('fulfillment').pickup_details; customer(o, 'ready_for_pickup', '', `Order ${o.number} is ready for pickup`, `Hi ${o.name},\n\nYour order ${o.number} is ready.\n\n${o.method_label}\n${d || ''}\n\nYour order page:\n${customerLink(o)}`); }
      if (step === 'picked_up') { db.prepare("UPDATE orders SET fulfillment_status='picked_up', status='completed', fulfilled_at=?, closed_at=? WHERE id=?").run(now(), now(), id); note(id, 'Picked up', userId); }
      if (step === 'shipped' || step === 'tracking') {
        db.prepare("UPDATE orders SET fulfillment_status='shipped', carrier=?, tracking=?, fulfilled_at=COALESCE(fulfilled_at,?) WHERE id=?").run(carrier, tracking, now(), id);
        note(id, `${step === 'shipped' ? 'Shipped' : 'Tracking updated'}${carrier ? ` with ${carrier}` : ''}${tracking ? `, tracking ${tracking}` : ''}`, userId);
        if (step === 'shipped' || (tracking && tracking !== o.tracking)) customer(o, 'shipped', step === 'shipped' ? '' : `:${tracking}`, step === 'shipped' ? `Order ${o.number} is on its way` : `Tracking for order ${o.number}`, `Hi ${o.name},\n\nYour order ${o.number} has shipped.\n${carrier ? `\nCarrier: ${carrier}` : ''}${tracking ? `\nTracking number: ${tracking}` : ''}\n\nYour order page:\n${customerLink(o)}`);
      }
      return byId.get(id);
    });
  }
  const complete = (id, userId) => { if (db.prepare("UPDATE orders SET status='completed', closed_at=? WHERE id=? AND status='open' AND fulfillment_status='shipped'").run(now(), id).changes) note(id, 'Marked as finished', userId); };

  // ---- webhooks and the background job -------------------------------------------
  async function handleEvent(providerName, ev) {
    const ins = db.prepare('INSERT INTO payment_events (provider,event_id,type,reference,received_at) VALUES (?,?,?,?,?) ON CONFLICT(provider,event_id) DO UPDATE SET deliveries=deliveries+1 RETURNING *').get(providerName, ev.id, ev.type, ev.reference || '', now());
    if (ins.processed_at) return 'duplicate';
    const done = (r) => { db.prepare('UPDATE payment_events SET processed_at=?, result=? WHERE id=?').run(now(), r, ins.id); return r; };
    if (ev.kind === 'revoked') { payments.markRevoked(providerName, ev.accountId); return done('revoked'); }
    const p = ev.checkoutId ? db.prepare('SELECT * FROM payments WHERE provider=? AND checkout_id=?').get(providerName, ev.checkoutId)
      : ev.providerOrderId ? db.prepare('SELECT * FROM payments WHERE provider=? AND provider_order_id=?').get(providerName, ev.providerOrderId)
        : ev.paymentId ? db.prepare('SELECT * FROM payments WHERE provider=? AND payment_id=?').get(providerName, ev.paymentId) : null;
    if (!p) return done('not ours');
    if (ev.accountId && p.account_id && ev.accountId !== p.account_id) return done('other account');
    if (ev.kind === 'refund') { const x = await payments.get(providerName).lookupRefund(p, ev.refundId); noticeRefund(p, x); return done(`refund ${x.status}`); }
    if (ev.kind === 'payment') return done(await reconcile(p));
    return done('ignored');
  }
  let running = false;
  async function tick() {
    if (running) return; running = true;
    try {
      for (const o of db.prepare("SELECT * FROM orders WHERE status='pending' AND expires_at<=? ORDER BY expires_at LIMIT 20").all(now())) await close(o, 'Checkout was not finished in time');
      for (const p of db.prepare("SELECT p.* FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.payment_status='unpaid' AND o.status='pending' AND p.checkout_id IS NOT NULL AND p.created_at<? AND COALESCE(p.checked_at,0)<? LIMIT 20").all(now() - 60e3, now() - 3 * 60e3)) { try { await reconcile(p); } catch (e) { log.error('reconcile', e); } }
      // Recently ended checkouts are looked at a few more times, in case a payment was in flight.
      for (const p of db.prepare("SELECT p.* FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.status='expired' AND o.payment_status='unpaid' AND p.checkout_id IS NOT NULL AND o.closed_at>? AND COALESCE(p.checked_at,0)<? LIMIT 20").all(now() - 24 * 3600e3, now() - 3600e3)) { try { await reconcile(p); } catch (e) { log.error('reconcile', e); } }
      for (const r of db.prepare("SELECT * FROM refunds WHERE status IN ('requested','pending') AND COALESCE(checked_at,created_at)<? LIMIT 20").all(now() - 2 * 60e3)) {
        if (r.status === 'requested') { try { await sendRefund(r); } catch { /* recorded on the order */ } }
        else if ((r.checked_at || 0) < now() - 3600e3) { const p = db.prepare('SELECT * FROM payments WHERE id=?').get(r.payment_id); try { noticeRefund(p, await payments.get(p.provider).lookupRefund(p, r.provider_refund_id)); } catch (e) { log.error('refund-check', e); } }
      }
    } finally { running = false; }
  }

  // In-person sale that wins over an unfinished online checkout holding the same item.
  async function eventSaleOverHold(variantId, qty, meta) {
    for (const o of db.prepare("SELECT o.* FROM reservations r JOIN orders o ON o.id=r.order_id WHERE r.variant_id=? AND r.state='held' AND o.status='pending' ORDER BY o.created_at DESC").all(variantId)) {
      const r = tx(() => stock.eventSale(variantId, qty, meta)); if (r.ok) return r;
      const c = await close(o, 'The item was sold in person');
      if (c === 'paid') throw new UserError(`This item was just paid for online (order ${o.number}). Please check before handing it over.`, 409);
      if (c !== 'closed') throw new UserError('We could not close the online checkout holding this item. Try again in a minute.', 409);
    }
    const r = tx(() => stock.eventSale(variantId, qty, meta));
    if (!r.ok) throw new UserError('There is not enough stock recorded for that sale.', 409); return r;
  }
  return { tx, byId: (id) => byId.get(id), byToken: (t) => db.prepare('SELECT * FROM orders WHERE token=?').get(t), items: (id) => itemsOf.all(id), payment: (id) => lastPayment.get(id), quote, methods, canCheckout, place, close, reconcile, refund, refundedCents, fulfill, complete, handleEvent, tick, eventSaleOverHold, note };
}
module.exports = { createOrders };
