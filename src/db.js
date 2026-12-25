// Opens the store's SQLite database and applies numbered migrations, each once and in its own transaction.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const MIGRATIONS = path.join(__dirname, '..', 'migrations');

function open(file) {
  if (file !== ':memory:') { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); process.umask(0o077); }
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');     // money data: never lose an acknowledged write
  db.pragma('busy_timeout = 5000');
  return db;
}

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name));
  const applied = [];
  for (const name of fs.readdirSync(MIGRATIONS).filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f)).sort()) {
    if (done.has(name)) continue;
    db.transaction(() => {
      db.exec(fs.readFileSync(path.join(MIGRATIONS, name), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, Date.now());
    }).immediate();
    applied.push(name);
  }
  return applied;
}

// A consistent copy, safe while the service is running.
function backupTo(db, dest) {
  if (fs.existsSync(dest)) throw new Error(`${dest} already exists`);
  db.prepare('VACUUM INTO ?').run(dest);
  fs.chmodSync(dest, 0o600);
}
module.exports = { open, migrate, backupTo };
