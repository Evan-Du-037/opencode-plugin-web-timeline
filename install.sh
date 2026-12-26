#!/usr/bin/env bash
# One-click installer for the "web-timeline" OpenCode GUI plugin.
#
# Usage:
#   ./install.sh              install (or update) into ~/.config/opencode/plugins/
#                             — a no-op when the latest version is already installed
#   ./install.sh --link       symlink instead of copy (development: edits apply
#                             after reloading the web page)
#   ./install.sh --uninstall  remove the plugin (or just run ./uninstall.sh)
#
# After a fresh install or update, reload the OpenCode web UI in the browser.
# The first run (and every run after the plugin files change) asks once to
# enable the plugin. A no-op run touches nothing, so the hash (and the
# approval) stays valid.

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
      sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

# Content digest of a plugin folder, ignoring .DS_Store, so a re-run is a
# true no-op when the installed copy already matches the source exactly.
folder_digest() {
  (
    cd "$1"
    find . -type f ! -name '.DS_Store' | LC_ALL=C sort | while IFS= read -r f; do
      printf '%s %s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$f"
    done | shasum -a 256 | cut -d' ' -f1
  )
}

# Remove the throwaway probe plugin from the earlier investigation, if present.
# Only deleted when it really is our probe (checked by its manifest id).
remove_probe() {
  local probe="$PLUGINS_DIR/$PROBE_DIR"
  if [ -d "$probe" ] && grep -q "^id = \"$PROBE_ID\"" "$probe/plugin.toml" 2>/dev/null; then
    rm -rf "$probe"
    echo "Removed probe plugin: $probe"
  fi
}

uninstall_plugin() {
  if is_link "$DEST" || [ -d "$DEST" ]; then
    rm -rf "$DEST"
    echo "Uninstalled: $DEST"
  else
    echo "Not installed: $DEST"
  fi
}

is_link() {
  if [ -L "$1" ]; then
    return 0
  fi
  if command -v fsutil.exe >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then
    fsutil.exe reparsepoint query "$(cygpath -w "$1")" >/dev/null 2>&1
    return $?
  fi
  return 1
}

create_link() {
  if command -v cmd.exe >/dev/null 2>&1 && command -v cygpath >/dev/null 2>&1; then
    cmd.exe //c mklink //J "$(cygpath -w "$DEST")" "$(cygpath -w "$PLUGIN_SRC")" >/dev/null
  else
    ln -s "$PLUGIN_SRC" "$DEST"
  fi
}

install_plugin() {
  if [ ! -f "$PLUGIN_SRC/plugin.toml" ] || [ ! -f "$PLUGIN_SRC/init.ts" ]; then
    echo "Plugin source incomplete in: $PLUGIN_SRC" >&2
    exit 1
  fi
  mkdir -p "$PLUGINS_DIR"

  local changed=0
  if [ "$LINK" -eq 1 ]; then
    if is_link "$DEST" && [ "$(readlink -f "$DEST")" = "$(readlink -f "$PLUGIN_SRC")" ]; then
      echo "Already linked (dev mode), nothing to do: $DEST"
    else
      rm -rf "$DEST"
      create_link
      echo "Linked (dev mode): $DEST -> $PLUGIN_SRC"
      changed=1
    fi
  else
    # Note: -d follows a symlink, so a --link installation is never "up to
    # date" in copy mode; plain install.sh switches back to a real copy.
    if ! is_link "$DEST" && [ -d "$DEST" ] && [ "$(folder_digest "$PLUGIN_SRC")" = "$(folder_digest "$DEST")" ]; then
      echo "Already installed and up to date, nothing to do: $DEST"
    else
      rm -rf "$DEST"
      cp -R "$PLUGIN_SRC" "$DEST"
      find "$DEST" -name '.DS_Store' -type f -delete
      echo "Installed (copy): $DEST"
      changed=1
    fi
  fi

  remove_probe

  if [ "$changed" -eq 1 ]; then
    echo
    echo "Done. Next steps:"
    echo "  1. Reload the OpenCode web UI in your browser."
    echo "  2. Confirm the 'Enable plugin \"Web Timeline\"?' dialog once."
    echo "  3. Hover the left edge of the chat to open the timeline; /timeline hides or shows it."
  else
    echo
    echo "Nothing changed; no reload or re-enable needed."
  fi
}

case "$ACTION" in
  install) install_plugin ;;
  uninstall) remove_probe; uninstall_plugin ;;
esac
