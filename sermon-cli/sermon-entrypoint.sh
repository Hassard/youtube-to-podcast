#!/bin/sh
# Entrypoint for the sermon automation image. Arguments are passed to
# `sermon-cli auto` (e.g. --dry-run, --url <url>).
set -eu

# YouTube regularly breaks older yt-dlp releases, so update on every run.
# A failed update (GitHub down, rate limit) shouldn't stop the run.
if ! yt-dlp -U; then
  echo "yt-dlp update failed; continuing with $(yt-dlp --version)"
fi

# The last scheduled run (Monday 09:xx, Europe/London) reports streams that
# still aren't ready. Override with FINAL_ATTEMPT_WEEKDAY (1=Mon … 7=Sun) and
# FINAL_ATTEMPT_HOUR (00-23) if the schedule changes.
if [ "$(date +%u)" = "${FINAL_ATTEMPT_WEEKDAY:-1}" ] && [ "$(date +%H)" = "${FINAL_ATTEMPT_HOUR:-09}" ]; then
  echo "Final scheduled attempt: will notify if the stream isn't ready"
  set -- --final-attempt "$@"
fi

exec node /app/sermon-cli/dist/index.js auto "$@"
