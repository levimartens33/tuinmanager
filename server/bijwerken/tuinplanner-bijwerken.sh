#!/usr/bin/env bash
# Installs the newest release tag nas-v<number>, and puts the previous version back when the new one
# does not answer. Runs as root: it never executes anything from the repository as root, and it does
# not update itself or the systemd units. Install it by hand, see ../INSTALL.md.
set -euo pipefail
umask 022

REPO=${REPO:?Zet REPO in /etc/tuinplanner/bijwerken.conf}
APP=${APP:-/opt/tuinplanner}
STATE=${STATE:-/var/lib/tuinplanner-update}
DATA_DIR=${DATA_DIR:-/var/lib/tuinplanner}
BACKUPS=${BACKUPS:-/var/backups/tuinplanner/voor-update}
SIGNERS=${SIGNERS:-/etc/tuinplanner/allowed_signers}
URL=${URL:-http://127.0.0.1:8787}
SERVICE=${SERVICE:-tuinplanner}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
AS_USER=${AS_USER-runuser -u tuinplanner --}
NODE=${NODE:-node}
TRIES=${TRIES:-20}

log() { echo "bijwerken: $*"; }

mkdir -p "$STATE"
chmod 700 "$STATE"
if command -v flock >/dev/null; then
  exec 9>"$STATE/slot"
  flock -n 9 || { log 'er loopt al een update'; exit 0; }
fi

# The files the server hands out, read from its source without running it.
static_files() {
  sed -n '/^const STATIC = \[/,/\];/p' "$1/server/server.mjs" | grep -o "'[A-Za-z0-9._-]*'" | tr -d "'"
}

healthy() {
  local files file ok
  files=$(static_files "$APP") || return 1
  for _ in $(seq "$TRIES"); do
    ok=1
    if curl -fsS -m 5 "$URL/api/info" 2>/dev/null | grep -q 'tuinplanner-sync'; then
      for file in $files; do curl -fsS -m 10 -o /dev/null "$URL/$file" 2>/dev/null || ok=0; done
      [ "$ok" = 1 ] && return 0
    fi
    sleep 1
  done
  return 1
}

roll_back() {
  log "$1 werkt niet, vorige versie terugzetten"
  echo "$1" >> "$STATE/mislukt"
  rm -rf "$APP.mislukt"
  if [ -d "$APP.vorige" ]; then
    [ -d "$APP" ] && mv "$APP" "$APP.mislukt"
    mv "$APP.vorige" "$APP"
  fi
  rm -f "$STATE/bezig"
  $SYSTEMCTL restart "$SERVICE" || true
  healthy || log 'LET OP: ook de vorige versie antwoordt niet'
}

# An update that was cut off (power failure, reboot) is undone first.
if [ -f "$STATE/bezig" ]; then roll_back "$(cat "$STATE/bezig")"; fi

cache=$STATE/repo.git
[ -d "$cache" ] || git init -q --bare "$cache"
git -C "$cache" fetch -q --force --prune --no-tags "$REPO" '+refs/tags/nas-v*:refs/tags/nas-v*'

tag=$(git -C "$cache" tag -l 'nas-v*' | grep -E '^nas-v[0-9]+(\.[0-9]+)*$' | sort -V | tail -n 1 || true)
[ -n "$tag" ] || exit 0
installed=$(cat "$STATE/versie" 2>/dev/null || true)
[ "$tag" != "$installed" ] || exit 0
# Never go back to an older tag, for instance after the newest one was deleted.
[ "$(printf '%s\n%s\n' "$installed" "$tag" | sort -V | tail -n 1)" = "$tag" ] || exit 0
if grep -qxF "$tag" "$STATE/mislukt" 2>/dev/null; then exit 0; fi

# With a list of signers on this machine, only tags signed by one of them are accepted.
if [ -f "$SIGNERS" ]; then
  git -C "$cache" -c gpg.format=ssh -c gpg.ssh.allowedSignersFile="$SIGNERS" verify-tag "$tag" >/dev/null 2>&1 \
    || { log "$tag is niet ondertekend door een bekende sleutel"; exit 1; }
  # The signed name must match, so an old signed tag cannot be pushed again as a newer one.
  [ "$(git -C "$cache" cat-file tag "$tag" | sed -n 's/^tag //p' | head -n 1)" = "$tag" ] \
    || { log "$tag draagt een andere naam dan ondertekend"; exit 1; }
fi

if git -C "$cache" ls-tree -r "$tag" | grep -q '^120000'; then log "$tag bevat symbolische links"; exit 1; fi

new=$APP.nieuw
rm -rf "$new"
mkdir -p "$new"
git -C "$cache" archive --format=tar "$tag" | tar -x --no-same-owner -C "$new"
chmod -R u=rwX,go=rX "$new"
if [ ! -f "$new/server/server.mjs" ] || [ -z "$(static_files "$new")" ]; then
  log "$tag is geen volledige app"
  exit 1
fi

# Database copy made by the version that is running now, as the service user.
$AS_USER env DATA_DIR="$DATA_DIR" "$NODE" "$APP/server/admin.mjs" backup "$BACKUPS/$tag" >/dev/null

echo "$tag" > "$STATE/bezig"
rm -rf "$APP.vorige"
mv "$APP" "$APP.vorige"
mv "$new" "$APP"

if $SYSTEMCTL restart "$SERVICE" && healthy; then
  echo "$tag" > "$STATE/versie"
  rm -f "$STATE/bezig"
  log "$tag geinstalleerd"
else
  roll_back "$tag"
  exit 1
fi
