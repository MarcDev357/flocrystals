// Staff sign-in: scrypt passwords, hashed session cookies, one-time invite and reset links, lockout.
'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { sha256, token, now, safeEqual, isEmail, oneLine, UserError } = require('./util');
const scrypt = promisify(crypto.scrypt);
const N = 1 << 15, IDLE = 12 * 3600e3, MAX = 14 * 24 * 3600e3, FRESH = 20 * 60e3;
const WEAK = ['password', 'wonderflo', 'flocrystals', 'crystals', 'qwerty', '123456', 'letmein'];

async function hashPassword(p) { const salt = crypto.randomBytes(16); const k = await scrypt(p.normalize('NFKC'), salt, 32, { N, r: 8, p: 1, maxmem: 128 * N * 8 * 2 }); return `s1$${salt.toString('base64')}$${k.toString('base64')}`; }
async function verifyPassword(p, stored) {
  const [v, salt, key] = String(stored || 's1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA').split('$');   // unknown accounts take just as long
  const k = await scrypt(String(p).slice(0, 200).normalize('NFKC'), Buffer.from(salt, 'base64'), 32, { N, r: 8, p: 1, maxmem: 128 * N * 8 * 2 });
  return v === 's1' && safeEqual(k.toString('base64'), key);
}
function checkPassword(p) {
  if (p.length < 12) throw new UserError('Use at least 12 characters. Three or four random words work well.');
  if (p.length > 200) throw new UserError('That password is too long.');
  const low = p.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (new Set(low).size < 5 || WEAK.some((w) => low.replace(w, '').length < 5 && low.includes(w))) throw new UserError('That password is too easy to guess. Try three or four random words.');
}

function createAuth(db, cfg, mail) {
  const COOKIE = cfg.secureCookies ? '__Host-wfs' : 'wfs';
  const byEmail = db.prepare('SELECT * FROM users WHERE email=?');
  const makeLink = (user, kind, hours) => {
    const t = token(); db.prepare('DELETE FROM user_tokens WHERE user_id=? AND used_at IS NULL').run(user.id);
    db.prepare('INSERT INTO user_tokens VALUES (?,?,?,?,NULL)').run(sha256(t), user.id, kind, now() + hours * 3600e3);
    return `${cfg.baseUrl}/admin/activate/${t}`;
  };
  const api = {
    invite({ email, name, role }) {
      email = oneLine(email).toLowerCase(); name = oneLine(name, 80);
      if (!isEmail(email)) throw new UserError('Enter a valid email address.');
      if (!name) throw new UserError('Enter a name.');
      if (!['owner', 'support'].includes(role)) throw new UserError('Choose a role.');
      let u = byEmail.get(email);
      if (u && u.status !== 'invited') throw new UserError('That person already has an account.');
      if (!u) { db.prepare('INSERT INTO users (email,name,role,created_at) VALUES (?,?,?,?)').run(email, name, role, now()); u = byEmail.get(email); }
      else { db.prepare('UPDATE users SET name=?, role=? WHERE id=?').run(name, role, u.id); u = byEmail.get(email); }
      const link = makeLink(u, 'invite', 72);
      mail.enqueue({ key: `invite:${sha256(link)}`, kind: 'account', to: email, isPrivate: true, subject: 'Your store account is ready', body: `Hi ${name},\n\nYour back office account is ready. Choose your password here (the link works once, for 3 days):\n\n${link}\n` });
      return { user: u, link };
    },
    resetLink(email) { const u = byEmail.get(oneLine(email)); return u && u.status === 'active' ? { user: u, link: makeLink(u, 'reset', 1) } : null; },
    requestReset(email) { const r = api.resetLink(email); if (r) mail.enqueue({ key: `reset:${sha256(r.link)}`, kind: 'account', to: r.user.email, isPrivate: true, subject: 'Choose a new password', body: `Hi ${r.user.name},\n\nUse this link to choose a new password. It works once, for 1 hour:\n\n${r.link}\n\nIf you did not ask for this, you can ignore it. Your password has not changed.\n` }); },
    tokenUser(t) { return db.prepare("SELECT u.*, k.kind, k.token_hash FROM user_tokens k JOIN users u ON u.id=k.user_id WHERE k.token_hash=? AND k.used_at IS NULL AND k.expires_at>? AND u.status!='disabled'").get(sha256(t), now()); },
    async activate(t, password) {
      checkPassword(password); const h = await hashPassword(password);
      return db.transaction(() => {
        const u = api.tokenUser(t); if (!u) throw new UserError('This link has expired or was already used. Ask for a new one.', 410);
        db.prepare('UPDATE user_tokens SET used_at=? WHERE token_hash=?').run(now(), u.token_hash);
        db.prepare("UPDATE users SET password_hash=?, status='active', failed_logins=0, locked_until=NULL WHERE id=?").run(h, u.id);
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
        return u;
      }).immediate();
    },
    async changePassword(id, password) {
      checkPassword(password); const h = await hashPassword(password);
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(h, id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      return db.prepare('SELECT * FROM users WHERE id=?').get(id);
    },
    async login(email, password) {
      const u = byEmail.get(oneLine(email)); const locked = u && u.locked_until > now();
      const ok = await verifyPassword(password, u && u.password_hash);
      if (ok && !locked && u.status === 'active') { db.prepare('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=? WHERE id=?').run(now(), u.id); return u; }
      if (u && !locked) { const n = u.failed_logins + 1; db.prepare('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?').run(n >= 8 ? 0 : n, n >= 8 ? now() + 15 * 60e3 : null, u.id); }
      return null;
    },
    start(ctx, user) { const id = token(); db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run(sha256(id), user.id, token(24), now(), now(), now()); ctx.cookie(COOKIE, id, { maxAge: MAX / 1000 }); },
    load(ctx) {
      const id = ctx.cookies[COOKIE]; if (!id) return;
      const s = db.prepare("SELECT s.*, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=? AND u.status='active'").get(sha256(id));
      if (!s || s.last_seen_at < now() - IDLE || s.created_at < now() - MAX) return;
      if (s.last_seen_at < now() - 60e3) db.prepare('UPDATE sessions SET last_seen_at=? WHERE id_hash=?').run(now(), s.id_hash);
      ctx.session = s; ctx.user = { id: s.user_id, name: s.name, email: s.email, role: s.role };
    },
    isFresh: (ctx) => ctx.session.fresh_at > now() - FRESH,
    async confirm(ctx, password) { const u = await api.login(ctx.user.email, password); if (u) db.prepare('UPDATE sessions SET fresh_at=? WHERE id_hash=?').run(now(), ctx.session.id_hash); return !!u; },
    end(ctx) { if (ctx.session) db.prepare('DELETE FROM sessions WHERE id_hash=?').run(ctx.session.id_hash); ctx.cookie(COOKIE, '', { maxAge: 0 }); },
    setStatus(id, status) { db.prepare('UPDATE users SET status=? WHERE id=?').run(status, id); if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); },
    cleanup() { db.prepare('DELETE FROM sessions WHERE last_seen_at<?').run(now() - IDLE); db.prepare('DELETE FROM user_tokens WHERE expires_at<?').run(now() - 7 * 864e5); },
  };
  return api;
}
// Fixed-window limits kept in memory; one process serves the site.
function createLimiter() {
  const m = new Map();
  setInterval(() => { const t = now(); for (const [k, v] of m) if (v.until < t) m.delete(k); }, 60e3).unref();
  return (key, max, ms) => { const t = now(); let v = m.get(key); if (!v || v.until < t) { v = { n: 0, until: t + ms }; m.set(key, v); } return ++v.n <= max; };
}
module.exports = { createAuth, createLimiter, hashPassword, verifyPassword };
