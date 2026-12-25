// A small router and request helpers on node:http.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const Busboy = require('busboy');
const { UserError } = require('./util');

const TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function securityHeaders(cfg) {
  const csp = cfg.umami ? CSP.replace("script-src 'self'", `script-src 'self' ${new URL(cfg.umami.src).origin}`).replace("connect-src 'self'", `connect-src 'self' ${new URL(cfg.umami.src).origin}`) : CSP;
  const h = { 'Content-Security-Policy': csp, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), usb=()', 'Cross-Origin-Opener-Policy': 'same-origin' };
  if (cfg.secureCookies) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  if (!cfg.allowIndexing) h['X-Robots-Tag'] = 'noindex, nofollow';
  return h;
}
const parseCookies = (h) => { const o = Object.create(null); for (const p of String(h || '').split(';')) { const i = p.indexOf('='); if (i > 0) { try { o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* ignore */ } } } return o; };

function readRaw(req, limit) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { bad(new UserError('That request is too large.', 413)); req.resume(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks))); req.on('error', bad);
  });
}
// Files are held in memory: at most 10 photos of 15 MB, signed-in staff only.
function readMultipart(req) {
  return new Promise((ok, bad) => {
    const body = new URLSearchParams(), files = []; let failed = null;
    let bb; try { bb = Busboy({ headers: req.headers, limits: { fileSize: 15 * 1024 * 1024, files: 10, fields: 600, fieldSize: 200 * 1024 } }); } catch { return bad(new UserError('That form could not be read.')); }
    bb.on('field', (k, v) => body.append(k, v));
    bb.on('file', (field, stream, info) => {
      const chunks = []; stream.on('data', (c) => chunks.push(c));
      stream.on('limit', () => { failed = new UserError(`“${info.filename}” is over 15 MB. Please choose a smaller photo.`, 413); });
      stream.on('end', () => { const data = Buffer.concat(chunks); if (data.length) files.push({ field, name: String(info.filename || 'photo').slice(0, 120), data }); });
    });
    bb.on('filesLimit', () => { failed = new UserError('Please upload up to 10 photos at a time.', 413); });
    bb.on('error', () => bad(new UserError('That upload was interrupted. Please try again.')));
    bb.on('close', () => (failed ? bad(failed) : ok({ body, files })));
    req.pipe(bb);
  });
}

class Ctx {
  constructor(req, res, app) {
    this.req = req; this.res = res; this.app = app; this.cfg = app.cfg; this.method = req.method;
    this.url = new URL(req.url, app.cfg.baseUrl); this.path = this.url.pathname; this.query = this.url.searchParams;
    this.cookies = parseCookies(req.headers.cookie); this.ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
    this.setCookies = []; this.body = new URLSearchParams(); this.files = []; this.headers = {};
  }
  cookie(name, value, { maxAge, httpOnly = true, path: p = '/' } = {}) {
    this.setCookies.push(`${name}=${encodeURIComponent(value)}; Path=${p}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${this.cfg.secureCookies ? '; Secure' : ''}${maxAge != null ? `; Max-Age=${maxAge}` : ''}`);
  }
  send(status, type, body, headers = {}) {
    if (this.res.headersSent) return;
    if (this.setCookies.length) this.res.setHeader('Set-Cookie', this.setCookies);
    this.res.writeHead(status, { ...this.app.secHeaders, 'Cache-Control': 'private, no-store', ...this.headers, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...headers });
    this.res.end(this.method === 'HEAD' ? undefined : body);
  }
  html(markup, status = 200, headers) { this.send(status, 'text/html; charset=utf-8', `<!doctype html>\n${markup}`, headers); }
  json(o, status = 200) { this.send(status, 'application/json', JSON.stringify(o)); }
  text(s, type = 'text/plain; charset=utf-8', headers) { this.send(200, type, s, headers); }
  // Same-site paths only; provider pages are reached through an explicit { external: true }.
  redirect(to, status = 303, { external = false } = {}) { if (!external && !/^\/(?![/\\])/.test(to)) to = '/'; this.send(status, 'text/plain', 'Redirecting', { Location: to }); }
  flash(kind, text) { this.cookie('flash', Buffer.from(JSON.stringify([kind, text])).toString('base64url'), { maxAge: 60 }); }
  takeFlash() {
    const v = this.cookies.flash; if (!v) return null;
    this.cookie('flash', '', { maxAge: 0 });
    try { const [k, t] = JSON.parse(Buffer.from(v, 'base64url').toString()); return ['ok', 'error'].includes(k) && typeof t === 'string' ? { kind: k, text: t.slice(0, 400) } : null; } catch { return null; }
  }
  // name[0][field] groups -> array of objects, in index order
  rows(name) {
    const m = new Map(); const re = new RegExp(`^${name}\\[(\\d{1,4})\\]\\[(\\w+)\\]$`);
    for (const [k, v] of this.body) { const x = re.exec(k); if (x) { const i = Number(x[1]); if (!m.has(i)) m.set(i, {}); m.get(i)[x[2]] = v; } }
    return [...m.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
  }
}

class Router {
  constructor() { this.routes = []; }
  add(method, pattern, opts, handler) {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const keys = []; const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    this.routes.push({ method, re, keys, opts, handler });
  }
  get(p, o, h) { this.add('GET', p, o, h); }
  post(p, o, h) { this.add('POST', p, o, h); }
  find(method, pathname) {
    const m = method === 'HEAD' ? 'GET' : method; let other = false;
    for (const r of this.routes) { const x = r.re.exec(pathname); if (!x) continue; if (r.method !== m) { other = true; continue; }
      const params = {}; try { r.keys.forEach((k, i) => { params[k] = decodeURIComponent(x[i + 1]); }); } catch { return { status: 400 }; }
      return { route: r, params }; }
    return { status: other ? 405 : 404 };
  }
}

// Static files, by exact name from a fixed folder; no path from the request reaches the disk unchecked.
function staticFiles(dir, prefix) {
  const files = new Map();
  (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = `${rel}/${e.name}`; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (TYPES[path.extname(e.name)]) files.set(prefix + r, path.join(d, e.name)); } })(dir, '');
  return files;
}
module.exports = { http, Router, Ctx, readRaw, readMultipart, securityHeaders, staticFiles, TYPES };
