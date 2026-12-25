// Chooses the one active payment provider and looks after the connection to Flo's own merchant account.
// Every provider offers: createCheckout, lookup, close, refund, lookupRefund, parseEvent, and (real ones) authorizeUrl, connect, disconnect.
'use strict';
const crypto = require('node:crypto');
const { now, seal, unseal, safeEqual, UserError } = require('../util');
const LABELS = { stripe: 'Stripe', square: 'Square', practice: 'Practice payments' };

function createPayments(db, cfg, settings, { log, overrides = {} }) {
  const row = (name) => db.prepare('SELECT * FROM payment_accounts WHERE provider=?').get(name);
  const store = {
    row, secret: (name) => { const r = row(name); return r?.secret ? JSON.parse(unseal(cfg.secret, r.secret)) : null; },
    save(name, a) {
      db.prepare(`INSERT INTO payment_accounts (provider,mode,account_id,account_name,location_id,secret,token_expires_at,status,connected_at,refreshed_at) VALUES (?,?,?,?,?,?,?,'connected',?,?)
        ON CONFLICT(provider) DO UPDATE SET mode=excluded.mode,account_id=excluded.account_id,account_name=excluded.account_name,location_id=excluded.location_id,secret=excluded.secret,token_expires_at=excluded.token_expires_at,status='connected',connected_at=excluded.connected_at,refreshed_at=excluded.refreshed_at`)
        .run(name, cfg.mode, a.accountId, a.accountName || '', a.locationId || '', a.secret ? seal(cfg.secret, JSON.stringify(a.secret)) : null, a.expiresAt || null, now(), now());
    },
    updateSecret(name, secret, expiresAt) { db.prepare('UPDATE payment_accounts SET secret=?, token_expires_at=?, refreshed_at=? WHERE provider=?').run(seal(cfg.secret, JSON.stringify(secret)), expiresAt, now(), name); },
  };
  const providers = { stripe: require('./stripe').create({ cfg, store, ...overrides.stripe }), square: require('./square').create({ cfg, store, log, ...overrides.square }) };
  if (cfg.sandbox) providers.practice = require('./practice').create({ db, cfg });
  const connected = (name) => { if (name === 'practice') return !!providers.practice; const r = row(name); return !!r && r.status === 'connected' && r.mode === cfg.mode; };
  const mac = (name, sid, ts) => crypto.createHmac('sha256', cfg.secret).update(`oauth|${name}|${sid}|${ts}`).digest('base64url');
  const api = {
    label: (n) => LABELS[n] || n, row, connected, store,
    get(name) { const p = providers[name]; if (!p) throw new Error(`payment provider ${name} is not available`); return p; },
    has: (name) => !!providers[name],
    chosen: () => settings.get('payments').provider || '',
    active() { const c = api.chosen() || (cfg.sandbox ? 'practice' : ''); return c && providers[c] && connected(c) ? providers[c] : null; },
    choose(name) { if (name && !connected(name)) throw new UserError(`Connect ${LABELS[name] || name} first.`); settings.set('payments', { provider: name }); },
    // incomplete -> sandbox (test money) -> live
    state() { const a = api.active(); if (!a || a.name === 'practice') return 'incomplete'; return cfg.livePayments ? 'live' : 'sandbox'; },
    oauthState: (name, session) => { const ts = now(); return `${ts}.${mac(name, session.id_hash, ts)}`; },
    checkState(name, session, state) { const [ts, sig] = String(state || '').split('.'); return /^\d+$/.test(ts) && Number(ts) > now() - 15 * 60e3 && safeEqual(sig || '', mac(name, session.id_hash, ts)); },
    markRevoked(name, accountId) { db.prepare("UPDATE payment_accounts SET status='disconnected', secret=NULL WHERE provider=? AND account_id=?").run(name, accountId); },
    async disconnect(name) {
      if (db.prepare("SELECT 1 FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.provider=? AND o.status='pending'").get(name)) throw new UserError('Someone is paying right now. Please try again in a few minutes.', 409);
      try { await providers[name].disconnect(); } catch (e) { log.error('disconnect', e); }
      api.markRevoked(name, row(name)?.account_id); if (api.chosen() === name) settings.set('payments', { provider: '' });
    },
    async maintain() { if (connected('square')) await providers.square.refreshIfDue(); },
  };
  return api;
}
module.exports = { createPayments, LABELS };
