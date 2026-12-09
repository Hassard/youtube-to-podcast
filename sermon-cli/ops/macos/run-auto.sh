#!/bin/sh
# Scheduled `sermon-cli auto` on the Mac (launchd, see install.sh).
# Mirrors sermon-entrypoint.sh. Arguments are passed to `auto`.
# Never prints .env: it reads only SERMON_LLM_BACKEND, OLLAMA_URL and the
# host and port of DATABASE_URL from it.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
cd "$SCRIPT_DIR/../.."   # sermon-cli/
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin"

echo "===== $(date '+%Y-%m-%d %H:%M:%S %Z') sermon-cli auto ====="

# YouTube regularly breaks older yt-dlp releases, so update on every run.
# A Homebrew install can't self-update (`yt-dlp -U` refuses), so use brew.
if brew list --formula yt-dlp >/dev/null 2>&1; then
  if ! HOMEBREW_NO_ENV_HINTS=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew upgrade yt-dlp; then
    echo "brew upgrade yt-dlp failed; continuing with $(yt-dlp --version)"
  fi
elif ! yt-dlp -U; then
  echo "yt-dlp update failed; continuing with $(yt-dlp --version)"
fi

# Reads one setting: exported first (it wins over .env, as with dotenv), then .env.
setting() {
  eval "val=\${$1:-}"
  if [ -z "$val" ] && [ -f .env ]; then
    val=$(grep -E "^[[:space:]]*$1=" .env | tail -n 1 | cut -d= -f2- | tr -d "\"' \r" || true)
  fi
  printf '%s' "$val"
}

backend=$(setting SERMON_LLM_BACKEND)
backend=${backend:-claude}
echo "LLM backend: $backend"
ollama_url=$(setting OLLAMA_URL)
ollama_url=${ollama_url:-http://127.0.0.1:11434}

# A database on this Mac (a kubectl tunnel or Docker) may still be starting,
# e.g. just after login; a remote one is left for auto to report.
db_host=""; db_port=""
hostport=$(setting DATABASE_URL | sed -E 's|^[a-z]+://([^@/]*@)?([^/?]*).*|\2|')
case "$hostport" in
  localhost:*|127.0.0.1:*) db_host=${hostport%:*}; db_port=${hostport##*:} ;;
  localhost|127.0.0.1) db_host=$hostport; db_port=5432 ;;
esac

# Wait up to ~5 minutes for the local database and Ollama. If they're still
# down, run anyway: auto reports the failure through its normal (deduped)
# notification path.
db_ok() { [ -z "$db_host" ] || nc -z "$db_host" "$db_port" >/dev/null 2>&1; }
llm_ok() { [ "$backend" != "ollama" ] || curl -sf "$ollama_url/api/tags" >/dev/null 2>&1; }
waited=0
until db_ok && llm_ok; do
  if [ "$waited" -ge 300 ]; then
    db_ok || echo "WARNING: database ($db_host:$db_port) still down after ${waited}s"
    llm_ok || echo "WARNING: Ollama ($ollama_url) still down after ${waited}s"
    break
  fi
  sleep 10
  waited=$((waited + 10))
done

# The last scheduled run (Monday 09:xx, Europe/London) reports streams that
# still aren't ready.
if [ "$(date +%u)" = "${FINAL_ATTEMPT_WEEKDAY:-1}" ] && [ "$(date +%H)" = "${FINAL_ATTEMPT_HOUR:-09}" ]; then
  echo "Final scheduled attempt: will notify if the stream isn't ready"
  set -- --final-attempt "$@"
fi

exec npx ts-node src/index.ts auto "$@"
