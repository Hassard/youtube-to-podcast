#!/bin/sh
# Unloads and removes the sermon LaunchAgents. Logs are kept.
#   ops/macos/uninstall.sh auto db-tunnel
# Use the SERMON_LABEL_PREFIX you installed with (default: local.sermons-archive).
set -eu

AGENTS="$HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"
PREFIX=${SERMON_LABEL_PREFIX:-local.sermons-archive}

case "$#" in 0) echo "Usage: $0 [auto] [db-tunnel]" >&2; exit 2 ;; esac

for name in "$@"; do
  case "$name" in
    db-tunnel|auto) ;;
    *) echo "Unknown agent '$name' (use db-tunnel, auto)" >&2; exit 2 ;;
  esac
  label="$PREFIX.sermon-$name"
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  rm -f "$AGENTS/$label.plist"
  echo "Removed $label"
done

# install.sh scheduled a Sunday wake for the auto job.
case " $* " in
  *" auto "*)
    echo "Cancelling the Sunday wake (sudo; cancels all repeating pmset events)"
    sudo pmset repeat cancel
    ;;
esac
