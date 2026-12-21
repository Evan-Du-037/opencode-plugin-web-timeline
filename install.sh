#!/usr/bin/env bash
# One-click installer for the "web-timeline" OpenCode GUI plugin.
#
# Usage:
#   ./install.sh              copy the plugin into ~/.config/opencode/plugins/
#   ./install.sh --link       symlink instead of copy (development: edits apply
#                             after reloading the web page)
#   ./install.sh --uninstall  remove the plugin
#
# After installing, reload the OpenCode web UI in the browser. The first run
# (and every run after the plugin files change) asks once to enable the plugin.

set -euo pipefail

PLUGIN_ID="web-timeline"
# Throwaway probe plugin from the investigation: folder name and manifest id.
PROBE_DIR="timeline-test"
PROBE_ID="tltest"

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_SRC="$SRC_DIR/$PLUGIN_ID"

CONF_DIR="${OPENCODE_CONFIG:-$HOME/.config/opencode}"
PLUGINS_DIR="$CONF_DIR/plugins"
DEST="$PLUGINS_DIR/$PLUGIN_ID"

ACTION="install"
LINK=0
for arg in "$@"; do
  case "$arg" in
    --link) LINK=1 ;;
    --uninstall) ACTION="uninstall" ;;
    -h|--help)
      sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

# Remove the throwaway probe plugin from the earlier investigation, if present.
# Only deleted when it really is our probe (checked by its manifest id).
remove_probe() {
  local probe="$PLUGINS_DIR/$PROBE_DIR"
  if [ -d "$probe" ] && grep -q "^id = \"$PROBE_ID\"" "$probe/plugin.toml" 2>/dev/null; then
    rm -rf "$probe"
    echo "Removed probe plugin: $probe"
  fi
}

uninstall() {
  if [ -L "$DEST" ] || [ -d "$DEST" ]; then
    rm -rf "$DEST"
    echo "Uninstalled: $DEST"
  else
    echo "Not installed: $DEST"
  fi
}

install_plugin() {
  if [ ! -f "$PLUGIN_SRC/plugin.toml" ] || [ ! -f "$PLUGIN_SRC/init.ts" ]; then
    echo "Plugin source incomplete in: $PLUGIN_SRC" >&2
    exit 1
  fi

  mkdir -p "$PLUGINS_DIR"

  if [ "$LINK" -eq 1 ]; then
    rm -rf "$DEST"
    ln -s "$PLUGIN_SRC" "$DEST"
    echo "Linked (dev mode): $DEST -> $PLUGIN_SRC"
  else
    rm -rf "$DEST"
    cp -R "$PLUGIN_SRC" "$DEST"
    echo "Installed (copy): $DEST"
  fi

  remove_probe

  echo
  echo "Done. Next steps:"
  echo "  1. Reload the OpenCode web UI in your browser."
  echo "  2. Confirm the 'Enable plugin \"Web Timeline\"?' dialog once."
  echo "  3. Open the timeline panel with /timeline or the sidebar '+' launcher."
}

case "$ACTION" in
  install) install_plugin ;;
  uninstall) remove_probe; uninstall ;;
esac
