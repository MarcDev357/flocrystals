// html`...` escapes every value unless it is already markup made by html`` or raw().
'use strict';
class Markup { constructor(s) { this.s = s; } toString() { return this.s; } }
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => MAP[c]);
const raw = (s) => new Markup(String(s));
const out = (v) => (v == null || v === false || v === true ? '' : v instanceof Markup ? v.s : Array.isArray(v) ? v.map(out).join('') : esc(v));
const html = (parts, ...vals) => new Markup(parts.reduce((a, p, i) => a + p + (i < vals.length ? out(vals[i]) : ''), ''));
const attr = (on, name) => (on ? raw(` ${name}`) : '');
// Plain text with blank lines -> paragraphs.
const paragraphs = (t) => String(t || '').split(/\n{2,}/).filter((p) => p.trim()).map((p) => html`<p>${p.split('\n').map((l, i) => (i ? html`<br>${l}` : l))}</p>`);
const jsonScript = (o) => raw(`<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`);
module.exports = { html, raw, esc, attr, paragraphs, jsonScript, Markup };
