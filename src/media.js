// Photos: every upload is decoded and re-encoded, so only real pictures are stored and phone location data is dropped.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { token, now, UserError } = require('./util');
const SIZES = [400, 800, 1600];
sharp.cache(false); sharp.concurrency(1);

function createMedia(db, cfg, settings) {
  const dir = path.join(cfg.dataDir, 'media'); fs.mkdirSync(dir, { recursive: true });
  const get = db.prepare('SELECT * FROM media WHERE id=?');
  const widths = (m) => SIZES.filter((w, i) => i === 0 || SIZES[i - 1] < m.width);
  const api = {
    dir, get: (id) => (id ? get.get(id) : undefined), widths,
    all: () => db.prepare('SELECT * FROM media ORDER BY id DESC').all(),
    async add(data, name, alt = '') {
      let meta; const img = sharp(data, { limitInputPixels: 80e6, failOn: 'error' });
      try { meta = await img.metadata(); } catch { meta = null; }
      if (!meta || !['jpeg', 'png', 'webp'].includes(meta.format)) throw new UserError(`“${name}” is not a JPG, PNG or WebP photo, so it was not added.`, 415);
      if (Math.min(meta.width, meta.height) < 200) throw new UserError(`“${name}” is too small. Use a photo at least 200 pixels wide.`);
      const key = token(12).replace(/[^A-Za-z0-9]/g, 'x'); const written = [];
      try {
        const base = await sharp(data, { limitInputPixels: 80e6 }).rotate().resize({ width: 1600, height: 2400, fit: 'inside', withoutEnlargement: true }).toBuffer({ resolveWithObject: true });
        for (const w of widths(base.info)) { const f = path.join(dir, `${key}-${w}.webp`); written.push(f); await sharp(base.data).resize({ width: w, withoutEnlargement: true }).webp({ quality: 78 }).toFile(f); }
        const j = path.join(dir, `${key}.jpg`); written.push(j); await sharp(base.data).flatten({ background: '#fff' }).resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 82, mozjpeg: true }).toFile(j);
        const id = db.prepare('INSERT INTO media (file_key,original_name,alt,width,height,created_at) VALUES (?,?,?,?,?,?)').run(key, name, alt, base.info.width, base.info.height, now()).lastInsertRowid;
        return get.get(id);
      } catch (e) { for (const f of written) fs.rmSync(f, { force: true }); if (e instanceof UserError) throw e; throw new UserError(`“${name}” could not be read. Try saving it again as a JPG.`, 415); }
    },
    usage(id) {
      const u = db.prepare('SELECT p.title FROM product_media pm JOIN products p ON p.id=pm.product_id WHERE pm.media_id=?').all(id).map((r) => r.title);
      for (const tb of ['categories', 'collections']) u.push(...db.prepare(`SELECT name FROM ${tb} WHERE image_id=?`).all(id).map((r) => r.name));
      const s = settings.imagesInUse().get(Number(id)); if (s) u.push(s); return u;
    },
    remove(id) {
      const m = get.get(id); if (!m) return; const used = api.usage(id);
      if (used.length) throw new UserError(`This photo is still used by: ${used.join(', ')}. Take it off there first.`, 409);
      db.prepare('DELETE FROM media WHERE id=?').run(id);
      for (const f of [...SIZES.map((w) => `${m.file_key}-${w}.webp`), `${m.file_key}.jpg`]) fs.rmSync(path.join(dir, f), { force: true });
    },
    file(name) { return /^[A-Za-z0-9]{12,24}(-(400|800|1600)\.webp|\.jpg)$/.test(name) ? path.join(dir, name) : null; },
  };
  return api;
}
module.exports = { createMedia };
