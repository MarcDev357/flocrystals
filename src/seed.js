// First-time content, taken word for word from the approved mockup. Safe to run again: anything already there is left alone.
// Sample products (sandbox only) use the mockup's names and photos. Their prices, sizes and stock are test values, and every page says so.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { now } = require('./util');
const ALT = {
  'flo-holding-oil': 'Flo holding a bottle of perfume oil at her market table', 'bracelet-stack': 'Close-up of stacked beaded gemstone bracelets', 'oil-shelves': 'Shelves of small perfume oil bottles with handwritten labels',
  'flo-amethyst-cluster': 'Flo holding a large amethyst cluster', 'bracelet-rack': 'A display rack full of beaded gemstone bracelets', 'egyptian-musk-oils': 'Perfume oil bottles including Egyptian Musk', 'oils-wooden-stand': 'Rows of perfume oil bottles on a wooden stand',
  'amethyst-tray': 'Raw amethyst clusters on a tray', 'selenite-and-amethyst': 'Selenite wands and amethyst on the market table', 'orange-bracelets-wrist': 'Warm orange and red beaded bracelets worn on a wrist', 'pendant-necklaces': 'Crystal pendant necklaces hanging on a stand',
  'incense-red-cup': 'Bundles of incense sticks in a red cup', 'blue-umbrella-balboa-park': 'Flo standing by her table under a blue umbrella in Balboa Park', 'booth-mural': 'Flo at her booth in front of a colorful mural', 'bracelets-market-table': 'Bracelets laid out on the market table',
  'rings-display': 'Rows of rings on display', 'booth-banner': 'The Go with the Flo booth banner', 'bracelets-velvet-stand': 'Beaded bracelets on a velvet stand',
};
async function seed(app, { samples = app.cfg.sandbox } = {}) {
  const { db, media, settings, catalog } = app, ids = {}, dir = path.join(__dirname, '..', 'seed', 'photos');
  for (const [k, alt] of Object.entries(ALT)) { const name = `${k}.jpg`, had = db.prepare('SELECT id FROM media WHERE original_name=?').get(name); ids[k] = had ? had.id : (await media.add(fs.readFileSync(path.join(dir, name)), name, alt)).id; }
  const text = {
    banner: { on: true, text: 'Black-owned · Homemade in SoCal · Find us weekends at Balboa Park', short: 'Black-owned · Homemade in SoCal' },
    hero: { eyebrow: 'Homemade bracelets · Crystals · Oils', heading: 'Go with', accent: 'the Flo.', intro: 'Everything from Flo’s market table, now online: homemade bracelets, raw crystals, and hand-labeled perfume oils from a Black-owned business based in SoCal.', button: 'Shop the table', link: 'Find Flo in person', image: ids['flo-holding-oil'], small_image: ids['bracelet-stack'] },
    shop: { heading: 'What’s on the table', intro: 'Three things Flo is known for. Pick where to start.', featured_heading: 'Fresh from the booth', featured_intro: 'A few favorites to get you started.' },
    market: { eyebrow: 'Shop in person', heading: 'Look for the blue umbrella.', text: 'Smell the oils and try on the bracelets before you buy. Flo sets up for weekend sales in Balboa Park, by the Museum of Art.', where: 'Balboa Park, San Diego', tip_title: 'Want to see it first?', tip_text: 'Stop by Flo’s weekend table in Balboa Park.', image: ids['blue-umbrella-balboa-park'] },
    about: { eyebrow: 'The maker', heading: 'Meet Flo.', text: 'Wonderflo is a Black-owned business based in SoCal. Flo makes the bracelets herself and brings her crystals and oils to market tables around San Diego.', story: '', image: ids['booth-mural'] },
    gallery: { heading: 'Follow the Flo', image1: ids['bracelets-market-table'], image2: ids['rings-display'], image3: ids['booth-banner'], image4: ids['bracelets-velvet-stand'], image5: ids['amethyst-tray'] },
    faq: { items: [] }, footer: { line: 'Black-owned. Based in SoCal.', signup: 'Hear about market dates and new batches', signup_on: true },
  };
  for (const [k, v] of Object.entries(text)) db.prepare('INSERT OR IGNORE INTO content (key,published,updated_at) VALUES (?,?,?)').run(k, JSON.stringify(v), now());
  const f = (...keys) => JSON.stringify(keys.map((key) => ({ key, label: catalog.FIELD_LIBRARY[key] })));
  const types = [['Perfume oil', f('scent', 'volume', 'ingredients'), 'How to wear it'], ['Crystal', f('stone', 'dimensions', 'weight'), 'Care'], ['Homemade bracelet', f('material', 'color', 'dimensions'), 'Care'], ['Jewelry', f('material', 'stone', 'color', 'dimensions'), 'Care'], ['Incense', f('scent', 'quantity'), 'How to use it']];
  if (!db.prepare('SELECT 1 FROM product_types').get()) types.forEach((t, i) => db.prepare('INSERT INTO product_types (name,fields,care_heading,sort) VALUES (?,?,?,?)').run(...t, i));
  if (!db.prepare('SELECT 1 FROM categories').get()) for (const [name, link, img] of [['Perfume Oils', 'Shop oils', 'oil-shelves'], ['Crystals', 'Shop crystals', 'flo-amethyst-cluster'], ['Bracelets & Jewelry', 'Shop jewelry', 'bracelet-rack']]) catalog.saveGroup('categories', null, { name, link_label: link, image_id: ids[img], published: true, in_menu: true });
  if (samples && !db.prepare('SELECT 1 FROM products').get()) {
    const cat = Object.fromEntries(catalog.categories(true).map((c) => [c.name, c.id])), type = Object.fromEntries(catalog.types().map((t) => [t.name, t.id])), T = 'This is a sample listing for testing the store. Flo will write the real description.';
    const one = (price, count, more = {}) => [{ price, count: String(count), track: '1', low: '1', ...more }];
    const list = [
      ['Egyptian Musk', 'Perfume oil', 'Perfume Oils', ['egyptian-musk-oils', 'oils-wooden-stand', 'oil-shelves', 'flo-holding-oil'], [...one('10.00', 6, { label: 'Test size 1' }), ...one('18.00', 3, { label: 'Test size 2' })]],
      ['African Musk', 'Perfume oil', 'Perfume Oils', ['oils-wooden-stand', 'egyptian-musk-oils'], one('10.00', 6)], ['Amethyst Cluster', 'Crystal', 'Crystals', ['amethyst-tray', 'flo-amethyst-cluster'], one('25.00', 2)],
      ['Selenite Wand', 'Crystal', 'Crystals', ['selenite-and-amethyst'], one('8.00', 10)], ['Beaded Gemstone Bracelet', 'Homemade bracelet', 'Bracelets & Jewelry', ['bracelet-stack', 'bracelet-rack'], one('15.00', 5)],
      ['Stacking Bracelet Set', 'Homemade bracelet', 'Bracelets & Jewelry', ['orange-bracelets-wrist', 'bracelets-market-table'], one('30.00', 3)], ['Crystal Pendant Necklace', 'Jewelry', 'Bracelets & Jewelry', ['pendant-necklaces'], one('20.00', 1)], ['Incense Sticks', 'Incense', '', ['incense-red-cup'], one('5.00', 12)]];
    list.forEach(([title, t, c, photos, variants], i) => { const id = catalog.save(null, { title, type_id: type[t], category_id: cat[c], description: T, featured: true, is_sample: true, variants }, null); catalog.setPhotos(id, photos.map((p) => ids[p])); db.prepare('UPDATE products SET sort=? WHERE id=?').run(i, id); catalog.setStatus(id, 'published'); });
  }
}
module.exports = { seed };
