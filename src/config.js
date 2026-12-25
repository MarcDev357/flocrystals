// Everything that comes from the environment, checked once at start. docs/DEPLOY.md lists each variable.
'use strict';
const path = require('node:path');

function loadConfig(env = process.env) {
  const need = (k) => { if (!env[k]) throw new Error(`${k} is not set`); return env[k]; };
  const appEnv = env.APP_ENV || 'sandbox';
  if (!['sandbox', 'production'].includes(appEnv)) throw new Error('APP_ENV must be sandbox or production');
  const sandbox = appEnv === 'sandbox';
  const baseUrl = need('BASE_URL').replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(baseUrl)) throw new Error('BASE_URL must be an origin such as https://example.com');
  if (!sandbox && !baseUrl.startsWith('https://')) throw new Error('BASE_URL must use https in production');
  const secret = need('APP_SECRET');
  if (!/^[0-9a-f]{64}$/i.test(secret)) throw new Error('APP_SECRET must be 64 hex characters (openssl rand -hex 32)');
  // Two separate switches guard real money: the environment, and an explicit approval flag.
  const livePayments = env.LIVE_PAYMENTS_APPROVED === 'yes';
  if (livePayments && sandbox) throw new Error('LIVE_PAYMENTS_APPROVED cannot be used with APP_ENV=sandbox');
  const mode = livePayments ? 'live' : 'sandbox';
  const checkKey = (k, prefix) => { if (env[k] && !env[k].startsWith(prefix)) throw new Error(`${k} does not match ${mode} mode`); return env[k] || ''; };
  const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    appEnv, sandbox, baseUrl, secret, mode, livePayments,
    secureCookies: baseUrl.startsWith('https://'),
    allowIndexing: !sandbox && env.ALLOW_INDEXING === 'yes',
    host: '127.0.0.1', port: Number(env.PORT || 8805),
    dataDir: path.resolve(env.DATA_DIR || './data'),
    holdMinutes: 35,          // Stripe's shortest allowed checkout is 30 minutes; ours ends just after it
    commit: env.APP_COMMIT || '',
    umami: env.UMAMI_WEBSITE_ID ? { src: env.UMAMI_SRC, id: env.UMAMI_WEBSITE_ID } : null,
    smtp: env.SMTP_HOST ? { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: env.SMTP_SECURE === 'true', user: env.SMTP_USER || '', pass: env.SMTP_PASS || '' } : null,
    mailFrom: env.MAIL_FROM || '',
    mailAllow: sandbox ? list(env.MAIL_TEST_RECIPIENTS) : null,       // null = anyone (production only)
    stripe: { secretKey: checkKey('STRIPE_SECRET_KEY', mode === 'live' ? 'sk_live_' : 'sk_test_'), clientId: env.STRIPE_CLIENT_ID || '', webhookSecret: env.STRIPE_WEBHOOK_SECRET || '' },
    square: { appId: checkKey('SQUARE_APP_ID', mode === 'live' ? 'sq0idp-' : 'sandbox-sq0idb-'), appSecret: env.SQUARE_APP_SECRET || '', webhookKey: env.SQUARE_WEBHOOK_KEY || '' },
  };
}
module.exports = { loadConfig };
