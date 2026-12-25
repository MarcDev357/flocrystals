#!/bin/bash
# One-time server setup for the Wonderflo sandbox. Safe to run again: it keeps an existing
# environment file, preview login and data. Run from the repository: sudo deploy/setup-server.sh
# It does not touch any other site. The certificate is a separate step (docs/DEPLOY.md).
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Must run as root." >&2; exit 1; }
cd "$(dirname "$0")"

id flocrystals >/dev/null 2>&1 || useradd --system --home-dir /var/lib/flocrystals --no-create-home --shell /usr/sbin/nologin flocrystals
id flocrystalsdeploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash flocrystalsdeploy

install -d -m 755 /opt/flocrystals-deploy
install -m 755 dispatch.sh apply.sh cli.sh /opt/flocrystals-deploy/
install -d -m 755 /var/lib/flocrystals-deploy /var/lib/flocrystals-deploy/app /var/lib/flocrystals-deploy/app/sandbox
install -d -m 700 /var/lib/flocrystals-deploy/releases
install -d -m 700 -o flocrystalsdeploy -g flocrystalsdeploy /var/lib/flocrystals-deploy/incoming
install -d -m 700 -o flocrystals -g flocrystals /var/lib/flocrystals /var/lib/flocrystals/sandbox /var/lib/flocrystals/backups /var/lib/flocrystals/backups/sandbox

install -d -m 750 /etc/flocrystals
if [ ! -f /etc/flocrystals/sandbox.env ]; then
  ( umask 077; cat > /etc/flocrystals/sandbox.env <<ENV
APP_ENV=sandbox
BASE_URL=https://flowcrystals.vwwsandbox.com
PORT=8805
DATA_DIR=/var/lib/flocrystals/sandbox
APP_SECRET=$(openssl rand -hex 32)
ENV
  )
fi

T=$(mktemp); echo 'flocrystalsdeploy ALL=(root) NOPASSWD: /opt/flocrystals-deploy/apply.sh sandbox *' > "$T"
visudo -cqf "$T" && install -m 440 "$T" /etc/sudoers.d/flocrystals-deploy; rm -f "$T"

for f in flocrystals-sandbox.log flocrystals-deploy.log; do [ -e "/var/log/$f" ] || install -m 640 /dev/null "/var/log/$f"; done
install -m 644 logrotate /etc/logrotate.d/flocrystals
install -m 644 flocrystals-sandbox.service flocrystals-sandbox-backup.service flocrystals-sandbox-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable flocrystals-sandbox.service
systemctl enable --now flocrystals-sandbox-backup.timer
echo "Server is ready for the first release."
