#!/usr/bin/env bash
# Save the Telegram bot's token on the box. Run it yourself, from your own terminal:
#
#   ssh -t Sonar-VPS2 sudo bash /opt/curb/alerts/save-token.sh
#
# It asks for the token without showing it, checks it with Telegram, and writes it to a file only root can read.
# The token is never printed, never an argument (so not in the process list), and never leaves the box except to
# Telegram. Run it again to replace the token; then deploy with SERVICES=alerts.
set -euo pipefail
FILE="${FILE:-/etc/curb/alerts.secret.env}"

trap 'stty echo 2>/dev/null || true' EXIT
printf 'Paste the bot token from BotFather, then press Enter (nothing will show): '
IFS= read -rs token
printf '\n'
token="${token//[[:space:]]/}"
if ! [[ "$token" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{30,}$ ]]; then
  echo "That doesn't look like a bot token. Nothing was saved. Run this again." >&2
  exit 1
fi

# The URL goes in on stdin: as an argument, any user on the box could read it while curl runs.
answer="$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$token" | curl -sS -m 15 -K - 2>/dev/null || true)"
name="$(printf '%s' "$answer" | sed -n 's/.*"username":"\([A-Za-z0-9_]*\)".*/\1/p')"
if [ -z "$name" ]; then
  echo "Telegram didn't accept that token, or didn't answer. Nothing was saved. Run this again." >&2
  exit 1
fi

umask 077
printf 'TELEGRAM_BOT_TOKEN=%s\n' "$token" > "$FILE.new"
mv "$FILE.new" "$FILE"
echo "Saved. The bot is @$name."
