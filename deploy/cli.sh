#!/bin/bash
# Runs a store maintenance command as the service user with the service's settings.
#   sudo /opt/flocrystals-deploy/cli.sh sandbox invite owner <email> <name>
#   sudo /opt/flocrystals-deploy/cli.sh sandbox help
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Must run as root." >&2; exit 1; }
TARGET="${1:-}"; shift || true
case "$TARGET" in sandbox) ;; *) echo "Use: cli.sh sandbox <command>" >&2; exit 1 ;; esac
exec systemd-run --quiet --pipe --wait --collect -p User=flocrystals -p Group=flocrystals -p UMask=0077 \
  -p WorkingDirectory="/var/lib/flocrystals-deploy/app/$TARGET/current" -p EnvironmentFile="/etc/flocrystals/$TARGET.env" \
  /usr/bin/node src/cli.js "$@"
