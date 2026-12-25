// Store settings (live as soon as they are saved) and storefront content (saved as a draft, then published).
// Both are described by the field lists below; the back office builds its forms from them and validates against them.
'use strict';
const { now, parseMoney, isEmail, clean, oneLine, UserError, US_STATES } = require('./util');

const TZ = ['America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu'];
const SETTINGS = {
  store: { title: 'Store name and logo', intro: 'This appears in the header, on receipts and in search results.', fields: [
    { key: 'name', label: 'Store name', type: 'text', required: true, max: 80 },
    { key: 'tagline', label: 'Small line under the name', type: 'text', max: 60 },
    { key: 'logo', label: 'Logo (optional)', type: 'image', hint: 'Without a logo, the store name is shown in your brand lettering.' },
    { key: 'about', label: 'One sentence about the store', type: 'textarea', max: 300, hint: 'Used by search engines and when someone shares your link.' }] },
  contact: { title: 'Contact details', intro: 'How customers reach you, and where we tell you about orders.', fields: [
    { key: 'notify_email', label: 'Send my order alerts to', type: 'email', required: true, hint: 'Only you see this address.' },
    { key: 'email', label: 'Email shown to customers', type: 'email' },
    { key: 'phone', label: 'Phone shown to customers', type: 'text', max: 30 },
    { key: 'sender_name', label: 'Name on emails we send', type: 'text', max: 60, hint: 'Leave empty to use your store name.' },
    { key: 'low_stock_emails', label: 'Email me when something is running low', type: 'check' }] },
  address: { title: 'Business address and currency', intro: 'Your address is private unless you choose to show it.', fields: [
    { key: 'street', label: 'Street address', type: 'text', max: 120 }, { key: 'city', label: 'City', type: 'text', max: 80 },
    { key: 'state', label: 'State', type: 'select', options: ['', ...US_STATES] }, { key: 'zip', label: 'ZIP code', type: 'text', max: 10, pattern: /^\d{5}(-\d{4})?$/, error: 'Enter a 5-digit ZIP code.' },
    { key: 'show_address', label: 'Show this address on my website', type: 'check' },
    { key: 'currency', label: 'Currency', type: 'select', required: true, options: ['USD'], hint: 'US dollars. Ask Veteran Web Works if you ever need another currency.' },
    { key: 'timezone', label: 'Time zone', type: 'select', required: true, options: TZ }] },
  fulfillment: { title: 'Pickup and shipping', intro: 'Turn on at least one. Customers choose at checkout.', fields: [
    { key: 'pickup', label: 'Offer pickup', type: 'check' },
    { key: 'pickup_label', label: 'Name for pickup', type: 'text', max: 60, hint: 'For example: Pick up at Flo’s market table' },
    { key: 'pickup_details', label: 'Pickup instructions', type: 'textarea', max: 600, hint: 'Where, when, and what to bring.' },
    { key: 'ship', label: 'Offer shipping (United States)', type: 'check' },
    { key: 'ship_details', label: 'Shipping information for customers', type: 'textarea', max: 600, hint: 'For example, how soon you pack orders.' },
    { key: 'methods', label: 'Shipping choices', type: 'rows', max: 5, item: 'shipping choice', fields: [
      { key: 'label', label: 'Name', type: 'text', max: 60, required: true }, { key: 'price', label: 'Price', type: 'money', required: true },
      { key: 'free_over', label: 'Free when the order is over (optional)', type: 'money' }] },
    { key: 'exclude_states', label: 'States you do not ship to (optional)', type: 'text', max: 200, hint: 'Two-letter codes with commas, for example: AK, HI' }] },
  tax: { title: 'Sales tax', intro: 'Ask your tax professional or your state which rates apply to you. We never guess a rate.', fields: [
    { key: 'mode', label: 'Do you collect sales tax online?', type: 'select', required: true, options: [['', 'Choose…'], ['none', 'No, do not add tax'], ['rates', 'Yes, use the rates below']] },
    { key: 'pickup_rate', label: 'Rate for pickup orders (%)', type: 'percent' },
    { key: 'rates', label: 'Rates for shipped orders', type: 'rows', max: 51, item: 'state rate', fields: [
      { key: 'state', label: 'State', type: 'select', options: ['', ...US_STATES], required: true }, { key: 'rate', label: 'Rate (%)', type: 'percent', required: true }] },
    { key: 'tax_shipping', label: 'Also charge tax on the shipping price', type: 'check' }] },
  policies: { title: 'Store policies', intro: 'Written by you, in your own words. Customers see these before they pay.', fields: [
    { key: 'returns', label: 'Returns and refunds', type: 'textarea', max: 5000 }, { key: 'shipping', label: 'Shipping and pickup', type: 'textarea', max: 5000 },
    { key: 'privacy', label: 'Privacy', type: 'textarea', max: 8000 }, { key: 'terms', label: 'Terms of sale', type: 'textarea', max: 8000 }] },
  social: { title: 'Social links', intro: 'Paste the full link to each page.', fields: [
    { key: 'instagram', label: 'Instagram', type: 'url' }, { key: 'facebook', label: 'Facebook', type: 'url' }, { key: 'tiktok', label: 'TikTok', type: 'url' }, { key: 'youtube', label: 'YouTube', type: 'url' }] },
  seo: { title: 'Search engines', intro: 'What people see for your home page in search results.', fields: [
    { key: 'title', label: 'Home page title', type: 'text', max: 70 }, { key: 'description', label: 'Home page description', type: 'textarea', max: 170 },
    { key: 'share_image', label: 'Picture used when your link is shared', type: 'image' }] },
  payments: { hidden: true, fields: [{ key: 'provider', type: 'select', options: ['', 'stripe', 'square', 'practice'] }] },
  setup: { hidden: true, fields: [] },
};

const DEFAULTS = {
  store: { name: 'Wonderflo', tagline: 'Crystals & Oils' }, contact: { low_stock_emails: true },
  address: { currency: 'USD', timezone: 'America/Los_Angeles' }, social: { instagram: 'https://www.instagram.com/wonderflocrystalsandoils/' },
};

const t = (key, label, max = 200) => ({ key, label, type: 'text', max });
const area = (key, label, max = 800, hint) => ({ key, label, type: 'textarea', max, hint });
const CONTENT = {
  banner: { title: 'Top banner', where: '/', fields: [{ key: 'on', label: 'Show the banner', type: 'check' }, t('text', 'Banner text', 140), t('short', 'Shorter text for phones', 60)] },
  hero: { title: 'Home page: welcome', where: '/', fields: [t('eyebrow', 'Small line above the heading', 80), t('heading', 'Heading', 40), t('accent', 'Heading, colored part', 40), area('intro', 'Introduction', 400), t('button', 'Main button', 40), t('link', 'Second link', 40), { key: 'image', label: 'Main photo', type: 'image' }, { key: 'small_image', label: 'Small round photo', type: 'image' }] },
  shop: { title: 'Home page: shop sections', where: '/#shop', fields: [t('heading', 'Categories heading', 60), t('intro', 'Categories line', 140), t('featured_heading', 'Featured products heading', 60), t('featured_intro', 'Featured products line', 140)] },
  market: { title: 'Find Flo (markets)', where: '/find-flo', fields: [t('eyebrow', 'Small line', 60), t('heading', 'Heading', 60), area('text', 'Text', 600), t('where', 'Usual place', 100), t('tip_title', 'Product page tip, bold part', 60), t('tip_text', 'Product page tip', 160), { key: 'image', label: 'Photo', type: 'image' }] },
  about: { title: 'About Flo', where: '/about', fields: [t('eyebrow', 'Small line', 60), t('heading', 'Heading', 60), area('text', 'Short introduction (also on the home page)', 800), area('story', 'Your story, in your own words', 6000), { key: 'image', label: 'Photo', type: 'image' }] },
  gallery: { title: 'Follow the Flo photos', where: '/#follow', fields: [t('heading', 'Heading', 60), ...[1, 2, 3, 4, 5].map((n) => ({ key: `image${n}`, label: `Photo ${n}`, type: 'image' }))] },
  faq: { title: 'Questions and answers', where: '/faq', fields: [{ key: 'items', label: 'Questions', type: 'rows', max: 30, item: 'question', fields: [{ key: 'q', label: 'Question', type: 'text', max: 160, required: true }, { key: 'a', label: 'Answer', type: 'textarea', max: 1200, required: true }] }] },
  footer: { title: 'Footer', where: '/', fields: [t('line', 'Line under the name', 100), t('signup', 'Email sign-up label', 100), { key: 'signup_on', label: 'Show the email sign-up', type: 'check' }] },
};

// Turns submitted text into a stored value, or throws with the reason.
function readField(f, value) {
  const s = f.type === 'textarea' ? clean(value, f.max || 1000) : oneLine(value, f.max || 400);
  const bad = (m) => { throw new UserError(m); };
  if (f.type === 'check') return value === '1';
  if (!s) { if (f.required) bad(`${f.label}: please fill this in.`); return ''; }
  switch (f.type) {
    case 'email': return isEmail(s) ? s : bad(`${f.label}: that does not look like an email address.`);
    case 'url': { let u; try { u = new URL(s); } catch { bad(`${f.label}: paste the full link, starting with https://`); } return u.protocol === 'https:' ? u.href : bad(`${f.label}: the link must start with https://`); }
    case 'money': { const c = parseMoney(s); return Number.isNaN(c) ? bad(`${f.label}: enter a price such as 6.50`) : c; }
    case 'percent': return /^\d{1,2}(\.\d{1,4})?$/.test(s.replace(/%$/, '')) ? Number(s.replace(/%$/, '')) : bad(`${f.label}: enter a percentage such as 7.75`);
    case 'image': return /^\d+$/.test(s) ? Number(s) : '';
    case 'select': return f.options.some((o) => (Array.isArray(o) ? o[0] : o) === s) ? s : bad(`${f.label}: please choose from the list.`);
    default: return f.pattern && !f.pattern.test(s) ? bad(`${f.label}: ${f.error}`) : s;
  }
}
// Reads a whole section from a form. Returns { value, errors: {fieldKey: message} }.
function readSection(def, ctx) {
  const value = {}, errors = {};
  for (const f of def.fields) {
    if (f.type === 'rows') {
      value[f.key] = [];
      ctx.rows(f.key).slice(0, f.max + 1).forEach((row, i) => {
        if (!f.fields.some((c) => String(row[c.key] || '').trim())) return;
        const r = {}; for (const c of f.fields) { try { r[c.key] = readField(c, row[c.key]); } catch (e) { errors[f.key] = `Row ${i + 1}. ${e.message}`; r[c.key] = String(row[c.key] || ''); } }
        value[f.key].push(r);
      });
      if (value[f.key].length > f.max) errors[f.key] = `Please keep this to ${f.max}.`;
    } else { try { value[f.key] = readField(f, ctx.body.get(f.key)); } catch (e) { errors[f.key] = e.message; value[f.key] = ctx.body.get(f.key); } }
  }
  return { value, errors };
}

function createSettings(db) {
  const getS = db.prepare('SELECT value FROM settings WHERE key=?'), getC = db.prepare('SELECT draft, published FROM content WHERE key=?');
  const parse = (s) => (s ? JSON.parse(s) : {});
  const api = {
    get: (k) => ({ ...(DEFAULTS[k] || {}), ...parse(getS.get(k)?.value) }),
    saved: (k) => !!getS.get(k),
    set(k, v) { db.prepare('INSERT INTO settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(k, JSON.stringify(v), now()); },
    content: (k, draft = false) => { const r = getC.get(k); return parse(draft ? r?.draft || r?.published : r?.published); },
    setDraft(k, v) { db.prepare('INSERT INTO content (key,draft,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET draft=excluded.draft, updated_at=excluded.updated_at').run(k, JSON.stringify(v), now()); },
    drafts: () => db.prepare('SELECT key FROM content WHERE draft IS NOT NULL').all().map((r) => r.key),
    publish: (k) => db.prepare('UPDATE content SET published=draft, draft=NULL, updated_at=? WHERE key=? AND draft IS NOT NULL').run(now(), k).changes,
    discard: (k) => db.prepare('UPDATE content SET draft=NULL WHERE key=? AND published IS NOT NULL').run(k).changes,
    // Every photo used by settings or content, so a photo in use is never deleted.
    imagesInUse() {
      const used = new Map();
      const scan = (defs, value, k) => { for (const f of defs[k]?.fields || []) if (f.type === 'image' && value[f.key]) used.set(Number(value[f.key]), defs[k].title); };
      for (const k of Object.keys(SETTINGS)) scan(SETTINGS, api.get(k), k);
      for (const k of Object.keys(CONTENT)) { scan(CONTENT, api.content(k), k); scan(CONTENT, api.content(k, true), k); }
      return used;
    },
  };
  return api;
}
module.exports = { SETTINGS, CONTENT, createSettings, readSection };
