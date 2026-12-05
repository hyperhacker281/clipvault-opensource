#!/bin/bash
# Clipvault laptop helper (macOS / Linux): two-way text clipboard sync that keeps running in the
# background, even with Clipvault closed, and starts by itself when you log in.
#
#   Install:    bash clipvault-sync.sh               (once; that's all)
#   Uninstall:  bash ~/.clipvault/clipvault-sync.sh --uninstall
#   Run in the foreground to watch it:  bash ~/.clipvault/clipvault-sync.sh --run
#   Options (environment): CLIPVAULT_DEVICE="MacBook"  CLIPVAULT_URL=https://clipvault.example.invalid
# Needs Tailscale on. Text only (use the Clipvault page for files and images).
URL="${CLIPVAULT_URL:-https://clipvault.example.invalid}"
DEVICE="${CLIPVAULT_DEVICE:-$(scutil --get ComputerName 2>/dev/null || hostname -s 2>/dev/null || echo Laptop)}"
INTERVAL="${CLIPVAULT_INTERVAL:-1}"
[ "$(uname)" = Darwin ] && export LANG="${LANG:-en_US.UTF-8}" LC_CTYPE="${LC_CTYPE:-UTF-8}"  # pbpaste/pbcopy keep accents and emoji
HOME_DIR="$HOME/.clipvault"
INSTALLED="$HOME_DIR/clipvault-sync.sh"
PLIST="$HOME/Library/LaunchAgents/com.clipvault.sync.plist"
UNIT="$HOME/.config/systemd/user/clipvault-sync.service"

install() {
  mkdir -p "$HOME_DIR"
  [ "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")" != "$INSTALLED" ] && cp "$0" "$INSTALLED"
  chmod +x "$INSTALLED"
  if [ "$(uname)" = Darwin ]; then
    mkdir -p "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.clipvault.sync</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$INSTALLED</string><string>--run</string></array>
  <key>EnvironmentVariables</key><dict><key>CLIPVAULT_URL</key><string>$URL</string><key>CLIPVAULT_DEVICE</key><string>$DEVICE</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/clipvault-sync.log</string><key>StandardErrorPath</key><string>/tmp/clipvault-sync.log</string>
</dict></plist>
PL
    launchctl unload "$PLIST" 2>/dev/null; launchctl load "$PLIST"
  else
    mkdir -p "$(dirname "$UNIT")"
    cat > "$UNIT" <<UN
[Unit]
Description=Clipvault clipboard sync
After=graphical-session.target
[Service]
Environment=CLIPVAULT_URL=$URL
Environment=CLIPVAULT_DEVICE=$DEVICE
ExecStart=/bin/bash $INSTALLED --run
Restart=always
RestartSec=5
[Install]
WantedBy=default.target
UN
    systemctl --user daemon-reload && systemctl --user enable --now clipvault-sync.service
  fi
  echo "Clipvault sync is installed and running in the background as '$DEVICE'."
  echo "It starts by itself every time you log in. Remove it with: bash $INSTALLED --uninstall"
}
uninstall() {
  if [ "$(uname)" = Darwin ]; then launchctl unload "$PLIST" 2>/dev/null; rm -f "$PLIST"
  else systemctl --user disable --now clipvault-sync.service 2>/dev/null; rm -f "$UNIT"; systemctl --user daemon-reload 2>/dev/null; fi
  rm -rf "$HOME_DIR"; echo "Clipvault sync removed."
}

case "$1" in
  --uninstall|--uninstall-login) uninstall; exit ;;
  --run) ;;
  *) install; exit ;;
esac

# ---------- the sync loop ----------
if command -v pbpaste >/dev/null; then get() { pbpaste; }; put() { pbcopy; }
elif [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then get() { wl-paste -n -t text 2>/dev/null; }; put() { wl-copy; }
elif command -v xclip >/dev/null; then get() { xclip -o -selection clipboard 2>/dev/null; }; put() { xclip -selection clipboard; }
else echo "No clipboard tool found (pbpaste, wl-paste or xclip)." >&2; exit 1; fi

latest_id() { curl -fsS -m 10 "$URL/api/clips/latest.id" 2>/dev/null; }
DEV_HDR="$(printf '%s' "$DEVICE" | sed 's/[^A-Za-z0-9 ._-]/_/g')"
last="$(get)"
lastid="$(latest_id)"
echo "Clipvault sync running as '$DEVICE' -> $URL"
norm() { printf '%s' "$1" | tr -d '\r' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//'; }
got=''
tick=0
while true; do
  sleep "$INTERVAL"
  now="$(get)"
  if [ -n "$now" ] && [ "$now" != "$last" ]; then
    last="$now"
    # never send back what just came in from another device
    if [ "$(norm "$now")" != "$got" ] && [ "${#now}" -le 2000000 ]; then
      if printf '%s' "$now" | curl -fsS -m 15 -o /dev/null -X POST -H 'X-Clipvault: 1' -H "X-Device: $DEV_HDR" \
           -H 'Content-Type: text/plain; charset=utf-8' --data-binary @- "$URL/api/clips"; then
        lastid="$(latest_id)"; echo "$(date +%T) sent ${#now} chars"
      fi
    fi
  fi
  tick=$((tick + 1))
  if [ $((tick % 2)) -eq 0 ]; then
    info="$(latest_id)"
    if [ -n "$info" ] && [ "$info" != "$lastid" ]; then
      lastid="$info"
      IFS=$'\t' read -r _id dev kind <<< "$info"
      if [ "$kind" = "text" ] && [ "$dev" != "$DEV_HDR" ]; then
        if curl -fsS -m 15 "$URL/api/clips/latest.txt" | put; then last="$(get)"; got="$(norm "$last")"; echo "$(date +%T) received text from $dev"; fi
      fi
    fi
  fi
done
