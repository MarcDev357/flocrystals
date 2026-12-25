// The email queue. A message is written in the same transaction as the thing it announces; a unique key makes a second
// copy impossible, and sending is retried with growing pauses. The sandbox only ever sends to approved test addresses.
'use strict';
const { now, isEmail } = require('./util');
const WAITS = [1, 5, 15, 60, 240, 720].map((m) => m * 60000);

function createMail(db, cfg, settings, transport) {
  if (!transport && cfg.smtp) transport = require('nodemailer').createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.secure, requireTLS: !cfg.smtp.secure && !/^(127\.|localhost)/.test(cfg.smtp.host), auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined, connectionTimeout: 15000, socketTimeout: 30000 });
  const ready = () => !!(transport && cfg.mailFrom);
  const api = {
    ready,
    // Returns true when the message is new.
    enqueue({ key, kind, to, subject, body, orderId = null, isPrivate = false }) {
      if (!to || !isEmail(to)) return false;
      return db.prepare('INSERT OR IGNORE INTO notifications (dedupe_key,kind,order_id,to_addr,subject,body,private,next_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(key, kind, orderId, to, subject.replace(/[\r\n]+/g, ' '), body, isPrivate ? 1 : 0, now(), now()).changes === 1;
    },
    owner(m) { return api.enqueue({ ...m, to: settings.get('contact').notify_email }); },
    // Why a message would not leave the building, or ''.
    heldReason(to) { if (cfg.mailAllow && !cfg.mailAllow.includes(to.toLowerCase())) return 'Sandbox: not an approved test address, so it was kept here.'; if (!ready()) return 'Email sending is not connected yet, so it was kept here.'; return ''; },
    async flush(limit = 20) {
      // A row stuck in "sending" means we stopped mid-send. We cannot know if it left, so it goes to a person instead of out twice.
      db.prepare("UPDATE notifications SET status='failed', last_error='Interrupted while sending. Check before sending again.' WHERE status='sending' AND next_at<?").run(now() - 5 * 60000);
      let n = 0;
      for (const m of db.prepare("SELECT * FROM notifications WHERE status='queued' AND next_at<=? ORDER BY id LIMIT ?").all(now(), limit)) {
        const held = api.heldReason(m.to_addr);
        if (held) { db.prepare("UPDATE notifications SET status='held', last_error=? WHERE id=?").run(held, m.id); continue; }
        if (!db.prepare("UPDATE notifications SET status='sending', attempts=attempts+1, next_at=? WHERE id=? AND status='queued'").run(now(), m.id).changes) continue;
        try {
          const c = settings.get('contact'), store = settings.get('store');
          await transport.sendMail({ from: { name: c.sender_name || store.name, address: cfg.mailFrom }, replyTo: c.email || undefined, to: m.to_addr, subject: (cfg.sandbox ? '[TEST] ' : '') + m.subject, text: m.body, messageId: `<n${m.id}.${m.created_at}@${new URL(cfg.baseUrl).hostname}>` });
          db.prepare("UPDATE notifications SET status='sent', sent_at=?, last_error='', body=CASE private WHEN 1 THEN '' ELSE body END WHERE id=?").run(now(), m.id); n++;
        } catch (e) {
          const tries = m.attempts + 1, wait = WAITS[tries - 1];
          db.prepare('UPDATE notifications SET status=?, next_at=?, last_error=? WHERE id=?').run(wait ? 'queued' : 'failed', now() + (wait || 0), String(e.message).slice(0, 300), m.id);
        }
      }
      return n;
    },
    retry: (id) => db.prepare("UPDATE notifications SET status='queued', attempts=0, next_at=?, last_error='' WHERE id=? AND status IN ('failed','held')").run(now(), id).changes,
  };
  return api;
}
module.exports = { createMail };
