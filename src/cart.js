// The shopping bag: kept on the server, found by a random cookie. Prices are never stored in it.
'use strict';
const { sha256, token, now, UserError } = require('./util');

function createCart(db, cfg, catalog) {
  const NAME = cfg.secureCookies ? '__Host-bag' : 'bag';
  const find = (ctx) => { const t = ctx.cookies[NAME]; return t ? db.prepare('SELECT * FROM carts WHERE token_hash=?').get(sha256(t)) : undefined; };
  const api = {
    find,
    ensure(ctx) {
      const c = find(ctx); if (c) return c; const t = token(); ctx.cookie(NAME, t, { maxAge: 30 * 86400 });
      db.prepare('INSERT INTO carts (token_hash,updated_at) VALUES (?,?)').run(sha256(t), now());
      return db.prepare('SELECT * FROM carts WHERE token_hash=?').get(sha256(t));
    },
    count: (cart) => (cart ? db.prepare('SELECT COALESCE(SUM(qty),0) n FROM cart_items WHERE cart_id=?').get(cart.id).n : 0),
    // Lines with today's price and stock, plus anything the customer needs to know. `ownHold` = units this same bag already holds.
    lines(cart) {
      if (!cart) return [];
      return db.prepare('SELECT * FROM cart_items WHERE cart_id=? ORDER BY rowid').all(cart.id).map((r) => {
        const v = catalog.sellable(r.variant_id); if (!v) return null;
        const own = db.prepare("SELECT COALESCE(SUM(r.qty),0) n FROM reservations r JOIN orders o ON o.id=r.order_id WHERE r.state='held' AND r.variant_id=? AND o.cart_id=?").get(v.id, cart.id).n;
        const left = v.left + own; let problem = '';
        if (!v.ok) problem = 'This item is no longer available.'; else if (left <= 0) problem = 'Sorry, this just sold out.'; else if (left < r.qty) problem = `Only ${left} left. Please lower the quantity.`;
        const photo = db.prepare('SELECT m.* FROM product_media pm JOIN media m ON m.id=pm.media_id WHERE pm.product_id=? ORDER BY pm.sort LIMIT 1').get(v.product_id);
        return { ...v, qty: r.qty, left, problem, photo, total: v.ok ? v.price * r.qty : 0 };
      }).filter(Boolean);
    },
    add(cart, variantId, qty) {
      const v = catalog.sellable(variantId); if (!v || !v.ok) throw new UserError('Sorry, this item is not available right now.', 409);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new UserError('Choose a quantity from 1 to 99.');
      const have = db.prepare('SELECT qty FROM cart_items WHERE cart_id=? AND variant_id=?').get(cart.id, variantId)?.qty || 0;
      if (v.left <= 0 && !have) throw new UserError(`Sorry, ${v.title} just sold out.`, 409);
      if (have + qty > v.left) throw new UserError(have ? `You already have ${have} in your bag, and only ${Math.max(v.left, have)} ${v.left === 1 ? 'is' : 'are'} available.` : `Only ${v.left} left. Please choose a smaller quantity.`, 409);
      if (!have && db.prepare('SELECT COUNT(*) n FROM cart_items WHERE cart_id=?').get(cart.id).n >= 50) throw new UserError('Your bag is full.');
      db.prepare('INSERT INTO cart_items VALUES (?,?,?) ON CONFLICT(cart_id,variant_id) DO UPDATE SET qty=qty+excluded.qty').run(cart.id, variantId, qty);
      api.touch(cart); return v;
    },
    set(cart, variantId, qty) { if (qty <= 0) db.prepare('DELETE FROM cart_items WHERE cart_id=? AND variant_id=?').run(cart.id, variantId); else db.prepare('UPDATE cart_items SET qty=? WHERE cart_id=? AND variant_id=?').run(Math.min(qty, 99), cart.id, variantId); api.touch(cart); },
    touch(cart) { db.prepare('UPDATE carts SET updated_at=? WHERE id=?').run(now(), cart.id); },
    details: (cart) => (cart?.checkout ? JSON.parse(cart.checkout) : null),
    setDetails(cart, d) { db.prepare('UPDATE carts SET checkout=?, updated_at=? WHERE id=?').run(d && JSON.stringify(d), now(), cart.id); },
    empty(cartId) { db.prepare('DELETE FROM cart_items WHERE cart_id=?').run(cartId); db.prepare('UPDATE carts SET checkout=NULL WHERE id=?').run(cartId); },
    cleanup() { db.prepare('DELETE FROM carts WHERE updated_at<?').run(now() - 30 * 864e5); },
  };
  return api;
}
module.exports = { createCart };
