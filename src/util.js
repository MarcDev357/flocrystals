'use strict';
const crypto = require('node:crypto');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const token = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const now = () => Date.now();

// "12", "12.5", "$1,234.50" -> cents. Anything else -> NaN. Empty -> null.
function parseMoney(s) {
  const t = String(s ?? '').trim().replace(/^\$/, '').replace(/,(?=\d{3}(\D|$))/g, '');
  if (!t) return null;
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(t);
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : NaN;
}
const money = (cents, currency = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
const moneyInput = (cents) => (cents == null ? '' : (cents / 100).toFixed(2));
const slugify = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
const isEmail = (s) => /^[^\s@<>"(),:;[\]\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) && s.length <= 254;
const clean = (s, max = 200) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
const oneLine = (s, max = 200) => clean(s, max).replace(/\s+/g, ' ');
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// AES-256-GCM for the payment tokens kept in the database.
function seal(hexKey, text) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function unseal(hexKey, blob) {
  const b = Buffer.from(blob, 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
// An error whose message is safe and useful to show to the person.
class UserError extends Error { constructor(message, status = 400, extra = {}) { super(message); this.status = status; Object.assign(this, extra); } }
const US_STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
module.exports = { sha256, token, now, parseMoney, money, moneyInput, slugify, isEmail, clean, oneLine, safeEqual, seal, unseal, UserError, US_STATES };
