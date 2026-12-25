// The only module that changes stock numbers. Every function must run inside a BEGIN IMMEDIATE transaction (db.tx),
// and every change is one conditional UPDATE: if the stock is not there, no row changes and the caller must stop.
'use strict';
const { now, UserError } = require('./util');

function createStock(db, { mail, settings, cfg }) {
  const V = db.prepare('SELECT v.*, p.title FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?');
  const move = (variantId, kind, delta, { note = '', orderId = null, userId = null, requestKey = null } = {}) => {
    const v = V.get(variantId);
    const id = db.prepare('INSERT INTO stock_movements (variant_id,kind,delta,on_hand_after,note,order_id,user_id,request_key,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(variantId, kind, delta, v.on_hand, note, orderId, userId, requestKey, now()).lastInsertRowid;
    lowCheck(v); return id;
  };
  function lowCheck(v) {
    if (!v.track_stock || v.low_stock_at == null) return;
    const low = v.on_hand - v.reserved <= v.low_stock_at;
    if (low && !v.low_alerted) {
      db.prepare('UPDATE variants SET low_alerted=1 WHERE id=?').run(v.id);
      if (settings.get('contact').low_stock_emails) {
        const name = v.title + (v.label ? ` (${v.label})` : ''), left = v.on_hand - v.reserved;
        const last = db.prepare('SELECT MAX(id) m FROM stock_movements WHERE variant_id=?').get(v.id).m;
        mail.owner({ key: `low:${v.id}:${last}`, kind: 'low_stock', subject: left ? `Running low: ${name}` : `Sold out: ${name}`, body: `${name} has ${left} left to sell.\n\nUpdate the count when you have more:\n${cfg.baseUrl}/admin/inventory\n` });
      }
    } else if (!low && v.low_alerted) db.prepare('UPDATE variants SET low_alerted=0 WHERE id=?').run(v.id);
  }
  return {
    // Holds stock for a checkout. False = not enough left.
    reserve(orderId, variantId, qty) {
      const v = V.get(variantId); if (!v) return false; if (!v.track_stock) return true;
      if (!db.prepare('UPDATE variants SET reserved=reserved+? WHERE id=? AND on_hand-reserved>=?').run(qty, variantId, qty).changes) return false;
      db.prepare('INSERT INTO reservations (order_id,variant_id,qty) VALUES (?,?,?)').run(orderId, variantId, qty); return true;
    },
    release(orderId) {
      for (const r of db.prepare("SELECT * FROM reservations WHERE order_id=? AND state='held'").all(orderId)) {
        db.prepare('UPDATE variants SET reserved=reserved-? WHERE id=?').run(r.qty, r.variant_id);
        db.prepare("UPDATE reservations SET state='released' WHERE id=?").run(r.id);
        lowCheck(V.get(r.variant_id));
      }
    },
    // Turns this order's holds into sales.
    sellHeld(orderId) {
      for (const r of db.prepare("SELECT * FROM reservations WHERE order_id=? AND state='held'").all(orderId)) {
        db.prepare('UPDATE variants SET reserved=reserved-?, on_hand=on_hand-? WHERE id=?').run(r.qty, r.qty, r.variant_id);
        db.prepare("UPDATE reservations SET state='sold' WHERE id=?").run(r.id);
        move(r.variant_id, 'online_sale', -r.qty, { orderId });
      }
    },
    // For a payment that arrived after its hold ended: all of the items, or none.
    sellLate(orderId, items) {
      const lines = items.filter((i) => i.tracked);
      for (const i of lines) { const v = i.variant_id && V.get(i.variant_id); if (!v || v.on_hand - v.reserved < i.qty) return false; }
      for (const i of lines) {
        db.prepare('UPDATE variants SET on_hand=on_hand-? WHERE id=?').run(i.qty, i.variant_id);
        db.prepare("UPDATE reservations SET state='sold' WHERE order_id=? AND variant_id=?").run(orderId, i.variant_id);
        move(i.variant_id, 'online_sale', -i.qty, { orderId, note: 'Paid after the hold ended' });
      }
      return true;
    },
    restock(variantId, qty, meta) { const v = V.get(variantId); if (!v || !v.track_stock) return; db.prepare('UPDATE variants SET on_hand=on_hand+? WHERE id=?').run(qty, variantId); move(variantId, 'restock', qty, meta); },
    // In-person sale. requestKey makes a double tap count once.
    eventSale(variantId, qty, { userId, note, requestKey }) {
      const seen = requestKey && db.prepare('SELECT id FROM stock_movements WHERE request_key=?').get(requestKey); if (seen) return { ok: true, id: seen.id, repeat: true };
      const v = V.get(variantId); if (!v) throw new UserError('That item no longer exists.', 404);
      if (!v.track_stock) throw new UserError('Stock is not counted for this item, so there is nothing to update.');
      if (!db.prepare('UPDATE variants SET on_hand=on_hand-? WHERE id=? AND on_hand-reserved>=?').run(qty, variantId, qty).changes) return { ok: false, held: v.reserved, onHand: v.on_hand };
      return { ok: true, id: move(variantId, 'event_sale', -qty, { userId, note, requestKey }) };
    },
    undoEventSale(movementId, userId) {
      const m = db.prepare("SELECT * FROM stock_movements WHERE id=? AND kind='event_sale' AND undone_by IS NULL").get(movementId);
      if (!m) throw new UserError('That sale was already undone.', 409);
      db.prepare('UPDATE variants SET on_hand=on_hand+? WHERE id=?').run(-m.delta, m.variant_id);
      const id = move(m.variant_id, 'undo_event_sale', -m.delta, { userId }); db.prepare('UPDATE stock_movements SET undone_by=? WHERE id=?').run(id, m.id);
    },
    // Sets the count on the shelf. `expected` is what the person was looking at, so a sale made meanwhile is not wiped out.
    setCount(variantId, count, { userId, note = '', expected, kind }) {
      const v = V.get(variantId); if (!v) throw new UserError('That item no longer exists.', 404);
      if (!Number.isInteger(count) || count < 0 || count > 1e6) throw new UserError('Enter a whole number, 0 or more.');
      if (expected != null && expected !== v.on_hand) throw new UserError(`The count for ${v.title} changed to ${v.on_hand} while you had this page open. Please check and save again.`, 409);
      if (count < v.reserved) throw new UserError(`${v.reserved} of ${v.title} ${v.reserved === 1 ? 'is' : 'are'} in a checkout right now, so the count cannot go below ${v.reserved}. Try again in a few minutes.`, 409);
      if (count === v.on_hand) return;
      db.prepare('UPDATE variants SET on_hand=? WHERE id=?').run(count, variantId);
      move(variantId, kind || 'count', count - v.on_hand, { userId, note });
    },
    recheck: (variantId) => lowCheck(V.get(variantId)),
  };
}
module.exports = { createStock };
