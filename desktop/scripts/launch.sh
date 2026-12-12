#!/bin/sh
# Starts the development build of SynTeX quickly, for the dock and app menu launcher.
# `npm run desktop` rebuilds everything (type check, vite, esbuild) on every start, which
# takes a few seconds; this only rebuilds what changed since the last build, then runs
# Electron directly instead of through three nested npm processes.
set -e
REPO=$(cd "$(dirname "$0")/../.." && pwd)
cd "$REPO"

# True if any file under the given paths is newer than $1 (or $1 doesn't exist).
stale() {
  out=$1; shift
  [ -e "$out" ] || return 0
  [ -n "$(find "$@" -newer "$out" -type f -print -quit 2>/dev/null)" ]
}

if stale web/dist/index.html web/src web/public web/index.html web/vite.config.ts shared; then
  (cd web && npx vite build --logLevel warn)
fi
if stale desktop/dist/main.mjs desktop/src desktop/build.mjs server/src shared; then
  (cd desktop && node build.mjs)
fi

# The AppArmor profile (install-apparmor-profile.sh) is attached to this exact binary.
exec "$REPO/node_modules/electron/dist/electron" "$REPO/desktop" "$@"
