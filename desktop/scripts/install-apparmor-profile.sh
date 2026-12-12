#!/bin/sh
# Ubuntu 23.10+ blocks unprivileged user namespaces unless an AppArmor profile allows them
# (kernel.apparmor_restrict_unprivileged_userns=1). Electron's sandbox needs them, so SynTeX
# started from the dock or app menu aborts with "The SUID sandbox helper binary was found,
# but is not configured correctly". This installs the same kind of profile Ubuntu ships for
# other Electron apps (Obsidian, VS Code, Signal): unconfined, it only grants `userns`, so
# Chromium's sandbox keeps working instead of being turned off.
#
# Run with sudo:   sudo sh desktop/scripts/install-apparmor-profile.sh
# To remove:       sudo sh desktop/scripts/install-apparmor-profile.sh --uninstall
set -e

PROFILE=/etc/apparmor.d/syntex
REPO=$(cd "$(dirname "$0")/../.." && pwd)

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo: sudo sh $0" >&2
  exit 1
fi

if [ "$1" = "--uninstall" ]; then
  if [ -f "$PROFILE" ]; then
    apparmor_parser -R "$PROFILE" 2>/dev/null || true
    rm -f "$PROFILE"
  fi
  echo "SynTeX AppArmor profile removed."
  exit 0
fi

# Covers the development build (Electron from this repository's node_modules) and the
# AppImage, which runs from a temporary mount such as /tmp/.mount_SynTeXab12cd/syntex.
cat > "$PROFILE" <<EOF
# Installed by SynTeX (desktop/scripts/install-apparmor-profile.sh).
# Allows everything; it only exists to let Electron's sandbox create user namespaces.

abi <abi/4.0>,
include <tunables/global>

profile syntex /{$REPO/node_modules/electron/dist/electron,tmp/.mount_SynTeX*/syntex} flags=(unconfined) {
  userns,

  include if exists <local/syntex>
}
EOF
# The repository path is absolute; strip its leading slash inside the {a,b} alternation.
sed -i "s#/{/#/{#" "$PROFILE"
chmod 644 "$PROFILE"
apparmor_parser -r "$PROFILE"
echo "SynTeX AppArmor profile installed: $PROFILE"
