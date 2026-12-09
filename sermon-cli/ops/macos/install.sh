#!/bin/sh
# Installs and (re)loads the sermon LaunchAgents for the current user.
#   ops/macos/install.sh auto                # the Sunday schedule
#   ops/macos/install.sh db-tunnel auto      # plus a kubectl tunnel to Postgres in Kubernetes
#
# Settings (environment variables, all optional):
#   SERMON_LABEL_PREFIX    launchd label prefix              (default: local.sermons-archive)
#   SERMON_K8S_NAMESPACE   db-tunnel: namespace of Postgres  (default: sermons)
#   SERMON_K8S_SERVICE     db-tunnel: Postgres Service       (default: svc/postgres)
#   SERMON_DB_TUNNEL_PORT  db-tunnel: local port             (default: 5433)
#   SERMON_WAKE_TIME       daily-repeat wake before the first run, "" to skip (default: 13:55:00)
# Use the same SERMON_LABEL_PREFIX with uninstall.sh.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$SCRIPT_DIR/../../.." && pwd)   # repo root (parent of sermon-cli)
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/sermons"
DOMAIN="gui/$(id -u)"
PREFIX=${SERMON_LABEL_PREFIX:-local.sermons-archive}
NAMESPACE=${SERMON_K8S_NAMESPACE:-sermons}
SERVICE=${SERMON_K8S_SERVICE:-svc/postgres}
PORT=${SERMON_DB_TUNNEL_PORT:-5433}
WAKE_TIME=${SERMON_WAKE_TIME-13:55:00}

case "$#" in 0) echo "Usage: $0 [db-tunnel] [auto]" >&2; exit 2 ;; esac
for name in "$@"; do
  case "$name" in
    db-tunnel|auto) ;;
    *) echo "Unknown agent '$name' (use db-tunnel, auto)" >&2; exit 2 ;;
  esac
done

mkdir -p "$AGENTS" "$LOGS"
chmod +x "$SCRIPT_DIR/run-auto.sh"

for name in "$@"; do
  label="$PREFIX.sermon-$name"
  # Two schedules would draft the same stream twice.
  others=$(launchctl list | awk '{print $3}' | grep -E "\.sermon-$name\$|\.sermons-$name\$" | grep -vx "$label" || true)
  if [ -n "$others" ]; then
    echo "Another sermon $name agent is already loaded: $others" >&2
    echo "Remove it first, or set SERMON_LABEL_PREFIX to match it." >&2
    exit 1
  fi

  kubectl=""
  if [ "$name" = db-tunnel ]; then
    kubectl=$(command -v kubectl) || { echo "kubectl not found on PATH" >&2; exit 1; }
  fi

  dest="$AGENTS/$label.plist"
  sed -e "s|__REPO__|$REPO|g" -e "s|__HOME__|$HOME|g" -e "s|__LABEL__|$label|g" \
      -e "s|__KUBECTL__|$kubectl|g" -e "s|__NAMESPACE__|$NAMESPACE|g" \
      -e "s|__SERVICE__|$SERVICE|g" -e "s|__PORT__|$PORT|g" \
      "$SCRIPT_DIR/sermon-$name.plist" > "$dest"
  plutil -lint "$dest" >/dev/null
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$dest"
  echo "Loaded $label ($dest)"
done

# launchd only runs the auto job on a full wake, so a Mac put to sleep from
# the menu would miss the whole Sunday window. Wake it just before the first
# run; with system sleep off (pmset sleep 0) it then stays awake.
case " $* " in
  *" auto "*)
    if [ -n "$WAKE_TIME" ]; then
      echo "Scheduling a wake every Sunday at $WAKE_TIME (sudo; replaces any other repeating pmset event)"
      sudo pmset repeat wakeorpoweron U "$WAKE_TIME"
      pmset -g sched
    fi
    ;;
esac

echo "Logs: $LOGS"
