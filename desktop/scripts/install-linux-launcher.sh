#!/bin/sh
# Installs a Linux launcher for the development build: SynTeX shows up in the app menu
# and the dock with its logo and can be pinned. Also sets the logo as the repository
# folder's icon (GNOME Files / Nautilus).
# To remove: sh desktop/scripts/install-linux-launcher.sh --uninstall
set -eu

REPO=$(cd "$(dirname "$0")/../.." && pwd)
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICONS="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
DESKTOP_FILE="$APPS/syntex.desktop"

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$DESKTOP_FILE" "$ICONS/512x512/apps/syntex.png" "$ICONS/scalable/apps/syntex.svg"
  gio set -t unset "$REPO" metadata::custom-icon 2>/dev/null || true
  echo "SynTeX launcher removed."
  exit 0
fi

NODE_BIN=$(dirname "$(command -v node)")

mkdir -p "$APPS" "$ICONS/512x512/apps" "$ICONS/scalable/apps"
cp "$REPO/desktop/build/icon.png" "$ICONS/512x512/apps/syntex.png"
cp "$REPO/desktop/build/icon.svg" "$ICONS/scalable/apps/syntex.svg"

# StartupWMClass must match the Electron window's WM_CLASS (package.json → desktopName);
# that's how the dock matches the window to this launcher and its logo.
# StartupNotify is off because Electron never reports that startup finished: GNOME would
# show a busy cursor for ~20 seconds after every launch, even after the window closed.
cat > "$DESKTOP_FILE" <<DESKTOP
[Desktop Entry]
Type=Application
Name=SynTeX
Comment=AI-assisted LaTeX editor
Exec=env PATH=$NODE_BIN:/usr/local/bin:/usr/bin:/bin sh "$REPO/desktop/scripts/launch.sh"
Icon=syntex
Terminal=false
Categories=Office;Publishing;
StartupWMClass=syntex
StartupNotify=false
DESKTOP

gtk-update-icon-cache -q -t "$ICONS" 2>/dev/null || true
update-desktop-database -q "$APPS" 2>/dev/null || true
gio set "$REPO" metadata::custom-icon "file://$REPO/desktop/build/icon.png" 2>/dev/null || true

echo "SynTeX launcher installed: $DESKTOP_FILE"

# Ubuntu 23.10+: without an AppArmor profile, Electron aborts when started from the dock.
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && [ ! -f /etc/apparmor.d/syntex ]; then
  echo
  echo "This system restricts user namespaces, so SynTeX can't start from the dock yet."
  echo "Allow it once with:  sudo sh $REPO/desktop/scripts/install-apparmor-profile.sh"
fi
