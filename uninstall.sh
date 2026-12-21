#!/usr/bin/env bash
# One-click uninstall for the "web-timeline" OpenCode GUI plugin.
# (Thin wrapper: the logic lives in install.sh.)
set -euo pipefail
exec "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/install.sh" --uninstall
