#!/bin/bash
# Applies a release tarball of the Wonderflo store. Runs as root through a sudoers rule
# that allows only this script for the flocrystalsdeploy user, so every argument is
# validated here. If the new release is not healthy, the previous one is put back.
#
#   sudo /opt/flocrystals-deploy/apply.sh sandbox <tarball>     (roll back: pass an older one from releases/)
#
# The database is copied before every release and never restored automatically, so
# migrations must only add things: the previous release has to keep working after them.
set -euo pipefail
umask 022

[ "$(id -u)" -eq 0 ] || { echo "Must run as root." >&2; exit 1; }

BASE=/var/lib/flocrystals-deploy
TARGET="${1:-}"
TARBALL="${2:-}"

case "$TARGET" in
  sandbox) SERVICE=flocrystals-sandbox; PORT=8805 ;;
  *) echo "Refused: unknown target '$TARGET'" >&2; exit 1 ;;
esac

if ! [[ "$TARBALL" =~ ^$BASE/(incoming|releases)/$TARGET-[0-9]{8}T[0-9]{6}Z\.tar\.gz$ ]] || [ -L "$TARBALL" ] || [ ! -f "$TARBALL" ]; then
  echo "Refused: bad tarball path '$TARBALL'" >&2; exit 1
fi

exec 9>"$BASE/apply.lock"
flock -n 9 || { echo "Another deploy is running." >&2; exit 1; }
exec > >(tee -a /var/log/flocrystals-deploy.log) 2>&1

TS=$(date -u +%Y%m%dT%H%M%SZ)
echo "=== $TS apply $TARGET from $(basename "$TARBALL")"

gzip -t "$TARBALL"
if tar -tzf "$TARBALL" | grep -qE '(^/|(^|/)\.\.(/|$))'; then
  echo "Refused: tarball contains absolute or parent paths" >&2; exit 1
fi
if tar -tvzf "$TARBALL" | grep -qE '^[^-d]'; then
  echo "Refused: tarball contains links or special files" >&2; exit 1
fi

APP="$BASE/app/$TARGET"
NEW="$APP/$TS"
mkdir -p "$NEW"
trap '[ -L "$APP/current" ] && [ "$(readlink -f "$APP/current")" = "$NEW" ] || rm -rf "$NEW"' EXIT
tar -xzf "$TARBALL" -C "$NEW" --no-same-owner --no-same-permissions
for f in package.json src/server.js src/cli.js migrations/001_init.sql node_modules/better-sqlite3/package.json; do
  [ -f "$NEW/$f" ] || { echo "Refused: the release has no $f" >&2; exit 1; }
done
COMMIT=$(head -c 40 "$NEW/COMMIT" 2>/dev/null | tr -cd '0-9a-f' || true)
echo "APP_COMMIT=$COMMIT" > "$NEW/release.env"
echo "Release commit: ${COMMIT:-unknown}"

OLD=""   # stays empty on the first release
[ -d "$APP/current/" ] && OLD=$(readlink -f "$APP/current")
healthy() {
  local i want="${1:0:7}" got
  for i in $(seq 1 20); do
    got=$(curl -fsS -m 3 "http://127.0.0.1:$PORT/healthz" 2>/dev/null) && [[ "$got" == *'"ok":true'* && "$got" == *"\"commit\":\"$want\""* ]] && return 0
    sleep 1
  done
  return 1
}

# Copy the database and photos, then switch.
systemctl start "$SERVICE-backup.service"
ln -sfn "$NEW" "$APP/current.new" && mv -Tf "$APP/current.new" "$APP/current"
systemctl restart "$SERVICE" || true

if ! healthy "$COMMIT"; then
  echo "The new release is not healthy. Last log lines:" >&2
  tail -n 15 "/var/log/$SERVICE.log" >&2 || true
  if [ -z "$OLD" ]; then
    systemctl stop "$SERVICE" || true; rm -f "$APP/current"; echo "There was no earlier release to go back to." >&2
  else
    ln -sfn "$OLD" "$APP/current.new" && mv -Tf "$APP/current.new" "$APP/current"
    systemctl restart "$SERVICE" || true
    OLDC=$(sed -n 's/^APP_COMMIT=//p' "$OLD/release.env" 2>/dev/null || true)
    if healthy "$OLDC"; then echo "Previous release $(basename "$OLD") is running again." >&2; else echo "PREVIOUS RELEASE IS NOT HEALTHY EITHER. Look at /var/log/$SERVICE.log" >&2; fi
  fi
  exit 1
fi

/opt/flocrystals-deploy/cli.sh "$TARGET" seed    # adds starting content only where there is none

case "$TARBALL" in "$BASE/incoming/"*)
  mv "$TARBALL" "$BASE/releases/"
  ls -1t "$BASE"/releases/"$TARGET"-*.tar.gz | tail -n +11 | xargs -r rm -f
esac
CUR=$(basename "$(readlink -f "$APP/current")")
find "$APP" -mindepth 1 -maxdepth 1 -type d -name '20*' ! -name "$CUR" | sort | head -n -2 | xargs -r rm -rf

echo "=== Deployed ${COMMIT:-unknown} to $TARGET at $(date -u +%FT%TZ)"
