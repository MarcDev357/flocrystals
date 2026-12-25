# Deployment

| | Sandbox |
|---|---|
| Address | https://flowcrystals.vwwsandbox.com (password, noindex) |
| Service | `flocrystals-sandbox` on 127.0.0.1:8805, user `flocrystals` |
| Settings and secrets | `/etc/flocrystals/sandbox.env` (root only) |
| Database and photos | `/var/lib/flocrystals/sandbox` (never inside a release) |
| Backups | `/var/lib/flocrystals/backups/sandbox`: nightly 10:15 UTC and before every release, 14 days |
| Releases | `/var/lib/flocrystals-deploy/releases` (last 10) |
| Logs | `/var/log/flocrystals-sandbox.log`, `/var/log/flocrystals-deploy.log` |

## Normal deploy
Feature branch → pull request → **Checks** (tests, `npm audit`, Lighthouse) → merge to `main` → **Deploy to sandbox**.
The server copies the database, switches to the new release and waits for `/healthz` to report the new commit. If it does not, the previous release is put back and the job fails.

## First-time setup
1. `sudo deploy/setup-server.sh` creates the users, folders, service, backup timer and a settings file with a fresh secret.
2. Copy `deploy/nginx-sandbox.conf` to `/etc/nginx/sites-available/flowcrystals.vwwsandbox.com`, create `/etc/nginx/vww-htpasswd/flocrystals.htpasswd`, link it into `sites-enabled`, run `nginx -t`, reload, then `sudo certbot --nginx -d flowcrystals.vwwsandbox.com --redirect`.
3. Make a deploy key. Put the public half in `/home/flocrystalsdeploy/.ssh/authorized_keys`, prefixed with
   `command="/opt/flocrystals-deploy/dispatch.sh",no-agent-forwarding,no-port-forwarding,no-pty,no-X11-forwarding,no-user-rc`.
   Add the private half and the output of `ssh-keyscan 44.223.155.189` as the GitHub secrets `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`.
4. Invite people: `sudo /opt/flocrystals-deploy/cli.sh sandbox invite owner <email> <name>` prints a one-time link.

When `deploy/*.sh` changes, run `setup-server.sh` again: releases never replace the scripts that install them.

## Settings (environment)
| Name | Meaning |
|---|---|
| `APP_ENV` | `sandbox` or `production` |
| `BASE_URL` | Public origin, no trailing slash |
| `PORT`, `DATA_DIR` | Local port; folder for the database and photos |
| `APP_SECRET` | 64 hex characters. Encrypts payment connections and signs links. **Losing it means reconnecting Square or Stripe** |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Email service and verified sender |
| `MAIL_TEST_RECIPIENTS` | Sandbox only: the only addresses that receive email. Everything else is kept, not sent |
| `STRIPE_*`, `SQUARE_*` | See [PAYMENTS.md](PAYMENTS.md). Live keys are refused in the sandbox |
| `LIVE_PAYMENTS_APPROVED` | `yes` only at an approved launch, production only |
| `ALLOW_INDEXING` | `yes` only at an approved launch, production only |
| `UMAMI_SRC`, `UMAMI_WEBSITE_ID` | Optional analytics |

After a change: `sudo systemctl restart flocrystals-sandbox`.

## Roll back
```bash
sudo ls /var/lib/flocrystals-deploy/releases
```
```bash
sudo /opt/flocrystals-deploy/apply.sh sandbox /var/lib/flocrystals-deploy/releases/<older>.tar.gz
```
The database is not rolled back, so orders are kept. That is why migrations may only add tables and columns.

## Restore a backup
This replaces all orders and products with the older copy. Orders made since then are lost from the store, but payments at Square or Stripe are not undone.
```bash
sudo systemctl stop flocrystals-sandbox
```
```bash
sudo mv /var/lib/flocrystals/sandbox /var/lib/flocrystals/sandbox.before-restore
```
```bash
sudo cp -a /var/lib/flocrystals/backups/sandbox/<date> /var/lib/flocrystals/sandbox
```
```bash
sudo systemctl start flocrystals-sandbox
```
If photos are missing or the store will not start, check that everything in the folder belongs to `flocrystals`.

**From the off-site copy.** Every night (03:30 UTC) `/var/www/analytics/offsite.sh` takes a fresh backup and uploads it, encrypted, to Google Drive as `flocrystals-sandbox-DATE.tar.gz`, kept for 30 days. Fetch and unpack it, then follow the steps above with the unpacked folder:
```bash
rclone copy gcrypt:daily/DATE/flocrystals-sandbox-DATE.tar.gz .
```
```bash
sudo tar -xzpf flocrystals-sandbox-DATE.tar.gz -C /var/lib/flocrystals/backups/sandbox
```
On a new server, also restore `/etc/flocrystals/sandbox.env` from `server-config-DATE.tar.gz` in the same Drive folder. Without its `APP_SECRET`, Square and Stripe must be reconnected. After unpacking on a new server, run `sudo chown -R flocrystals:flocrystals /var/lib/flocrystals`.

## Watching it
`/healthz` needs no password. It answers 200 only when the database works and the background jobs (expired holds, email, payment look-ups) ran in the last five minutes. Point the uptime monitor there. Failed emails and payment problems also show on the back office home page and under Emails.

## Launch checklist (needs approval)
Production domain and web server entry, production settings file, live provider keys with `LIVE_PAYMENTS_APPROVED=yes`, Flo reconnecting her account in live mode, one small real purchase and refund, `ALLOW_INDEXING=yes`, production backups added to `offsite.sh`, uptime monitor.
