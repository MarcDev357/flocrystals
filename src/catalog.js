// Products, categories and collections.
'use strict';
const { now, slugify, clean, oneLine, parseMoney, UserError } = require('./util');

const FIELD_LIBRARY = { material: 'Materials', color: 'Color', stone: 'Stone or crystal type', dimensions: 'Dimensions or size', volume: 'Bottle volume', scent: 'Scent notes', ingredients: 'Ingredients', weight: 'Weight', quantity: 'Number in the pack' };

// Addresses the site itself uses, so a category can never take one of them.
const RESERVED = new Set('shop search bag checkout order admin about contact faq find-flo policies collections signup webhooks media assets healthz practice-pay sitemap robots llms favicon'.split(' '));

function createCatalog(db, cfg, stock, media) {
  // Sample listings exist only in the sandbox. In production they can be neither seen nor bought.
  const VISIBLE = `p.status='published'${cfg.sandbox ? '' : ' AND p.is_sample=0'}`;
  const variantsOf = db.prepare('SELECT * FROM variants WHERE product_id=? AND active=1 ORDER BY sort, id');
  const mediaOf = db.prepare('SELECT m.* FROM product_media pm JOIN media m ON m.id=pm.media_id WHERE pm.product_id=? ORDER BY pm.sort, m.id');
  const BASE = 'SELECT p.*, t.name AS type_name, t.fields AS type_fields, t.care_heading, c.name AS category_name, c.slug AS category_slug, c.published AS category_published FROM products p LEFT JOIN product_types t ON t.id=p.type_id LEFT JOIN categories c ON c.id=p.category_id';
  const price = (v) => (v.price_cents == null ? null : v.sale_price_cents && v.sale_price_cents < v.price_cents ? v.sale_price_cents : v.price_cents);
  const left = (v) => (v.track_stock ? v.on_hand - v.reserved : Infinity);
  const full = (p) => {
    if (!p) return null;
    p.variants = variantsOf.all(p.id).map((v) => ({ ...v, price: price(v), left: left(v) })); p.photos = mediaOf.all(p.id);
    p.attributes = JSON.parse(p.attributes || '{}'); p.fields = JSON.parse(p.type_fields || '[]');
    const priced = p.variants.filter((v) => v.price != null);
    p.priced = priced.length > 0; p.min = priced.length ? Math.min(...priced.map((v) => v.price)) : null; p.max = priced.length ? Math.max(...priced.map((v) => v.price)) : null;
    p.inStock = priced.some((v) => v.left > 0); return p;
  };
  function uniqueSlug(table, wanted, id = 0) {
    const base = slugify(wanted); let s = base, n = 2;
    while ((table === 'categories' && RESERVED.has(s)) || db.prepare(`SELECT 1 FROM ${table} WHERE slug=? AND id!=?`).get(s, id)) s = `${base}-${n++}`; return s;
  }
  function changeSlug(kind, table, id, wanted) {
    const cur = db.prepare(`SELECT slug FROM ${table} WHERE id=?`).get(id).slug, next = uniqueSlug(table, wanted, id);
    if (next === cur) return;
    db.prepare(`UPDATE ${table} SET slug=? WHERE id=?`).run(next, id);
    db.prepare('DELETE FROM slug_redirects WHERE kind=? AND old_slug=?').run(kind, next);
    db.prepare('INSERT OR REPLACE INTO slug_redirects VALUES (?,?,?)').run(kind, cur, id);
  }
  const api = {
    FIELD_LIBRARY, price, left, VISIBLE,
    byId: (id) => full(db.prepare(`${BASE} WHERE p.id=?`).get(id)),
    publicBySlug: (slug) => full(db.prepare(`${BASE} WHERE p.slug=? AND ${VISIBLE}`).get(slug)),
    redirectFor(kind, slug) {
      const r = db.prepare('SELECT target_id FROM slug_redirects WHERE kind=? AND old_slug=?').get(kind, slug); if (!r) return null;
      if (kind === 'product') return db.prepare(`SELECT p.slug FROM products p WHERE p.id=? AND ${VISIBLE}`).get(r.target_id)?.slug;
      return db.prepare(`SELECT slug FROM ${kind === 'category' ? 'categories' : 'collections'} WHERE id=? AND published=1`).get(r.target_id)?.slug;
    },
    // The one place that decides whether something can be bought. Used by the bag, the review page and the final order.
    sellable(variantId) {
      const v = db.prepare(`SELECT v.*, p.title, p.slug, p.pickup_only, p.option_name, ${VISIBLE} AS visible FROM variants v JOIN products p ON p.id=v.product_id WHERE v.id=?`).get(variantId);
      if (!v) return null; return { ...v, price: price(v), left: left(v), ok: !!v.visible && !!v.active && v.price_cents != null };
    },
    list({ category, collection, q = '', sort = '', featured, exclude, limit = 200, offset = 0 } = {}) {
      const where = [VISIBLE], args = [];
      if (category) { where.push('p.category_id=?'); args.push(category); }
      if (collection) { where.push('p.id IN (SELECT product_id FROM collection_products WHERE collection_id=?)'); args.push(collection); }
      if (featured) where.push('p.featured=1');
      if (exclude) { where.push('p.id!=?'); args.push(exclude); }
      for (const w of q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) {
        const stem = w.length > 4 ? w.replace(/(ies|es|s)$/, '') : w, like = `%${stem.replace(/[\\%_]/g, '\\$&')}%`;
        where.push("(p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\' OR p.attributes LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\')"); args.push(like, like, like, like, like);
      }
      const rows = db.prepare(`${BASE} WHERE ${where.join(' AND ')} ORDER BY p.sort, p.published_at DESC, p.id`).all(...args).map(full);
      if (sort === 'price-low') rows.sort((a, b) => (a.min ?? Infinity) - (b.min ?? Infinity));
      if (sort === 'price-high') rows.sort((a, b) => (b.min ?? -1) - (a.min ?? -1));
      if (sort === 'newest') rows.sort((a, b) => b.published_at - a.published_at);
      if (!sort) rows.sort((a, b) => Number(b.inStock || !b.priced) - Number(a.inStock || !a.priced));   // sold-out items last
      return { total: rows.length, items: rows.slice(offset, offset + limit) };
    },
    categories: (all) => db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id=c.id AND ${all ? "p.status!='archived'" : VISIBLE}) AS n FROM categories c ${all ? '' : 'WHERE published=1'} ORDER BY sort, id`).all(),
    collections: (all) => db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM collection_products cp JOIN products p ON p.id=cp.product_id WHERE cp.collection_id=c.id AND ${all ? "p.status!='archived'" : VISIBLE}) AS n FROM collections c ${all ? '' : 'WHERE published=1'} ORDER BY sort, id`).all(),
    types: () => db.prepare('SELECT * FROM product_types ORDER BY sort, name').all().map((t) => ({ ...t, fields: JSON.parse(t.fields) })),
    // Saves the whole product form. Problems are collected so the person sees all of them at once.
    save(id, d, userId) {
      const errors = {}; const title = oneLine(d.title, 120); if (!title) errors.title = 'Give this product a name.';
      const rows = d.variants.map((r, i) => {
        const v = { id: Number(r.id) || null, label: oneLine(r.label, 60), sku: oneLine(r.sku, 40) || null, price: parseMoney(r.price), sale: parseMoney(r.sale), track: r.track !== '0' ? 1 : 0, count: String(r.count ?? '').trim(), expected: r.expected, low: String(r.low ?? '').trim(), weight: String(r.weight ?? '').trim(), remove: r.remove === '1' };
        if (v.remove) return v; const at = (k, m) => { errors[`v${i}_${k}`] = m; };
        if (Number.isNaN(v.price) || v.price === 0) at('price', 'Enter a price such as 12.00, or leave it empty for now.');
        if (Number.isNaN(v.sale) || v.sale === 0) at('sale', 'Enter a sale price such as 9.00, or leave it empty.');
        else if (v.sale != null && !(v.price > v.sale)) at('sale', 'The sale price must be lower than the regular price.');
        if (v.count && !/^\d{1,6}$/.test(v.count)) at('count', 'Enter a whole number, 0 or more.');
        if (v.low && !/^\d{1,5}$/.test(v.low)) at('low', 'Enter a whole number, or leave it empty.');
        if (v.weight && !/^\d{1,5}(\.\d{1,2})?$/.test(v.weight)) at('weight', 'Enter the weight in ounces, such as 3.5');
        if (v.sku && db.prepare('SELECT 1 FROM variants WHERE sku=? AND id!=?').get(v.sku, v.id || 0)) at('sku', 'Another item already uses this SKU.');
        return v;
      });
      const keep = rows.filter((v) => !v.remove);
      if (!keep.length) errors.variants = 'Keep at least one option.';
      if (keep.length > 1 && keep.some((v) => !v.label)) errors.variants = 'When there is more than one option, give each one a name (for example, a size).';
      if (new Set(keep.map((v) => v.label.toLowerCase())).size < keep.length) errors.variants = 'Two options have the same name.';
      const skus = keep.map((v) => v.sku?.toLowerCase()).filter(Boolean); if (new Set(skus).size < skus.length) errors.variants = 'Two options have the same SKU.';
      const category = db.prepare('SELECT id FROM categories WHERE id=?').get(Number(d.category_id) || 0)?.id || null, type = db.prepare('SELECT id FROM product_types WHERE id=?').get(Number(d.type_id) || 0)?.id || null;
      if (Object.keys(errors).length) throw new UserError('Please fix the highlighted fields.', 422, { errors });
      const attributes = {}; for (const [k, v] of Object.entries(d.attributes || {})) { const s = oneLine(v, 200); if (s) attributes[k] = s; }
      return db.transaction(() => {
        const t = now();
        if (!id) id = db.prepare('INSERT INTO products (slug,title,created_at,updated_at) VALUES (?,?,?,?)').run(uniqueSlug('products', d.slug || title), title, t, t).lastInsertRowid;
        else if (d.slug) changeSlug('product', 'products', id, d.slug);
        db.prepare('UPDATE products SET title=?,type_id=?,category_id=?,description=?,care=?,attributes=?,featured=?,pickup_only=?,is_sample=?,option_name=?,seo_title=?,seo_description=?,updated_at=? WHERE id=?')
          .run(title, type, category, clean(d.description, 6000), clean(d.care, 3000), JSON.stringify(attributes), d.featured ? 1 : 0, d.pickup_only ? 1 : 0, d.is_sample ? 1 : 0, oneLine(d.option_name, 30) || 'Size', oneLine(d.seo_title, 70), oneLine(d.seo_description, 170), t, id);
        rows.forEach((v, i) => {
          const cur = v.id && db.prepare('SELECT * FROM variants WHERE id=? AND product_id=?').get(v.id, id);
          if (v.remove) { if (cur) { if (cur.reserved) throw new UserError(`“${cur.label || title}” is in a checkout right now. Try removing it again in a few minutes.`, 409); db.prepare('UPDATE variants SET active=0, sku=NULL WHERE id=?').run(cur.id); } return; }
          let vid = cur?.id;
          if (!vid) vid = db.prepare('INSERT INTO variants (product_id) VALUES (?)').run(id).lastInsertRowid;
          else if (cur.reserved && cur.track_stock !== v.track) throw new UserError(`“${cur.label || title}” is in a checkout right now. Change stock counting again in a few minutes.`, 409);
          db.prepare('UPDATE variants SET label=?,sku=?,price_cents=?,sale_price_cents=?,track_stock=?,low_stock_at=?,weight_oz=?,sort=? WHERE id=?').run(v.label, v.sku, v.price, v.sale, v.track, v.low === '' ? null : Number(v.low), v.weight === '' ? null : Number(v.weight), i, vid);
          if (v.track && v.count !== '' && Number(v.count) !== (cur ? Number(v.expected) : 0)) stock.setCount(vid, Number(v.count), { userId, expected: cur ? Number(v.expected) : 0, kind: cur ? 'count' : 'initial', note: 'Product page' });
          else stock.recheck(vid);
        });
        db.prepare('DELETE FROM collection_products WHERE product_id=?').run(id);
        for (const c of d.collections || []) db.prepare('INSERT OR IGNORE INTO collection_products SELECT id, ? FROM collections WHERE id=?').run(id, Number(c));
        return Number(id);
      }).immediate();
    },
    // What still has to be done before a product can go live.
    problems(p) {
      const out = []; if (!p.photos.length) out.push('Add at least one photo.'); if (!p.photos.every((m) => m.alt.trim())) out.push('Describe each photo in a few words, for customers who cannot see it.');
      if (!p.priced) out.push('Add a price.'); if (!p.category_id) out.push('Choose a category.'); if (!p.description.trim()) out.push('Write a short description.'); return out;
    },
    setStatus(id, status) {
      const p = api.byId(id); if (!p) throw new UserError('That product no longer exists.', 404);
      if (status === 'published') { const probs = p.is_sample ? [] : api.problems(p); if (probs.length) throw new UserError(`Before publishing: ${probs.join(' ')}`, 422); }
      db.prepare('UPDATE products SET status=?, updated_at=?, published_at=CASE WHEN ?=\'published\' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id=?').run(status, now(), status, now(), id);
      return p;
    },
    duplicate(id) {
      const p = api.byId(id); if (!p) throw new UserError('That product no longer exists.', 404);
      return db.transaction(() => {
        const title = `${p.title} (copy)`.slice(0, 120), t = now();
        const nid = db.prepare(`INSERT INTO products (slug,title,type_id,category_id,description,care,attributes,pickup_only,is_sample,option_name,created_at,updated_at) SELECT ?,?,type_id,category_id,description,care,attributes,pickup_only,is_sample,option_name,?,? FROM products WHERE id=?`).run(uniqueSlug('products', title), title, t, t, id).lastInsertRowid;
        db.prepare('INSERT INTO variants (product_id,label,price_cents,sale_price_cents,track_stock,low_stock_at,weight_oz,sort) SELECT ?,label,price_cents,sale_price_cents,track_stock,low_stock_at,weight_oz,sort FROM variants WHERE product_id=? AND active=1').run(nid, id);
        db.prepare('INSERT INTO product_media SELECT ?,media_id,sort FROM product_media WHERE product_id=?').run(nid, id);
        db.prepare('INSERT INTO collection_products SELECT collection_id,? FROM collection_products WHERE product_id=?').run(nid, id);
        return Number(nid);
      }).immediate();
    },
    setPhotos(id, ids) {
      db.transaction(() => { db.prepare('DELETE FROM product_media WHERE product_id=?').run(id); ids.forEach((m, i) => db.prepare('INSERT OR IGNORE INTO product_media SELECT ?,id,? FROM media WHERE id=?').run(id, i, m)); db.prepare('UPDATE products SET updated_at=? WHERE id=?').run(now(), id); }).immediate();
    },
    saveGroup(table, id, d) {
      const kind = table === 'categories' ? 'category' : 'collection', name = oneLine(d.name, 60); if (!name) throw new UserError('Give it a name.');
      return db.transaction(() => {
        if (!id) id = db.prepare(`INSERT INTO ${table} (slug,name,sort) VALUES (?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM ${table}))`).run(uniqueSlug(table, name), name).lastInsertRowid;
        else changeSlug(kind, table, id, d.slug || name);
        db.prepare(`UPDATE ${table} SET name=?,description=?,image_id=?,published=?,sort=COALESCE(?,sort),seo_title=?,seo_description=? WHERE id=?`).run(name, clean(d.description, 1000), media.get(Number(d.image_id))?.id || null, d.published ? 1 : 0, /^\d{1,4}$/.test(d.sort || '') ? Number(d.sort) : null, oneLine(d.seo_title, 70), oneLine(d.seo_description, 170), id);
        if (kind === 'category') db.prepare('UPDATE categories SET in_menu=?, link_label=? WHERE id=?').run(d.in_menu ? 1 : 0, oneLine(d.link_label, 40), id);
        return Number(id);
      }).immediate();
    },
  };
  return api;
}
module.exports = { createCatalog, FIELD_LIBRARY };
