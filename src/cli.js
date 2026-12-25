// Maintenance commands: node src/cli.js <command>. Run as the service user with the service's environment.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./config');
const { createApp } = require('./server');
const { backupTo } = require('./db');
const HELP = `Commands:
  migrate                                  bring the database up to date
  seed                                     add the starting text, photos and (sandbox) sample products
  invite <owner|support> <email> <name>    create an account and print its one-time link
  reset-link <email>                       print a one-time password link
  backup <folder> [days to keep]           copy the database and photos
  remove-samples                           delete sample products that were never ordered, archive the rest`;
async function main([cmd, ...a]) {
  if (!cmd || cmd === 'help') return console.log(HELP);
  const app = createApp(loadConfig(), { quiet: true }), { db } = app;
  if (cmd === 'migrate') console.log('Database is up to date.');
  else if (cmd === 'seed') { await require('./seed').seed(app); console.log('Starting content is in place.'); }
  else if (cmd === 'invite') { const { link } = app.auth.invite({ role: a[0], email: a[1] || '', name: a.slice(2).join(' ') }); console.log(`One-time link (3 days):\n${link}`); }
  else if (cmd === 'reset-link') { const r = app.auth.resetLink(a[0] || ''); if (!r) throw new Error('No active account with that email'); console.log(`One-time link (1 hour):\n${r.link}`); }
  else if (cmd === 'backup') {
    const root = path.resolve(a[0] || ''), days = Number(a[1] || 14); if (!a[0]) throw new Error('Give a folder'); const dir = path.join(root, new Date().toISOString().replace(/[:.]/g, '-')); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    await backupTo(db, path.join(dir, 'store.db'));
    // Photos never change once written, so unchanged ones are hard links to the copy kept beside the backups.
    const pool = path.join(root, 'media'), out = path.join(dir, 'media'); fs.mkdirSync(pool, { recursive: true, mode: 0o700 }); fs.mkdirSync(out);
    for (const f of fs.readdirSync(app.media.dir)) { const p = path.join(pool, f); if (!fs.existsSync(p)) { fs.copyFileSync(path.join(app.media.dir, f), `${p}.part`); fs.renameSync(`${p}.part`, p); } fs.linkSync(p, path.join(out, f)); }
    for (const d of fs.readdirSync(root)) if (/^\d{4}-\d\d-\d\dT/.test(d) && fs.statSync(path.join(root, d)).mtimeMs < Date.now() - days * 864e5) fs.rmSync(path.join(root, d), { recursive: true });
    for (const f of fs.readdirSync(pool)) if (fs.statSync(path.join(pool, f)).nlink === 1) fs.rmSync(path.join(pool, f));
    console.log(dir);
  } else if (cmd === 'remove-samples') { for (const p of db.prepare('SELECT id FROM products WHERE is_sample=1').all()) { if (db.prepare('SELECT 1 FROM order_items i JOIN variants v ON v.id=i.variant_id WHERE v.product_id=?').get(p.id)) db.prepare("UPDATE products SET status='archived' WHERE id=?").run(p.id); else db.prepare('DELETE FROM products WHERE id=?').run(p.id); } console.log('Sample products are gone.'); }
  else throw new Error(`Unknown command\n${HELP}`);
  db.close();
}
main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
