#!/bin/bash
# Starts karafriends on SteamOS, from Steam or from the desktop. install.sh puts
# this next to the app. See docs/steamos.md.
app_dir=$(dirname "$(realpath "$0")")

# Steam adds its overlay and its own copies of system libraries to everything it
# starts, and ffmpeg and yt-dlp would load them too. Inside one of Steam's
# containers the library path has to stay, because the graphics driver is on it.
unset LD_PRELOAD
if [ ! -d /run/pressure-vessel ]; then
  unset LD_LIBRARY_PATH
fi

# /tmp is in memory here, and a night of songs is several gigabytes.
export TMPDIR="${XDG_CACHE_HOME:-$HOME/.cache}/karafriends/tmp"
songs_dir="$TMPDIR/karafriends_tmp"
mkdir -p "$songs_dir"
# Nothing else empties this folder. queue.json has the room's settings.
find "$songs_dir" -type f -mtime +14 \
  ! -name queue.json ! -name reading-cache.json -delete

log_dir="${XDG_STATE_HOME:-$HOME/.local/state}/karafriends"
mkdir -p "$log_dir"
[ -f "$log_dir/karafriends.log" ] &&
  mv -f "$log_dir/karafriends.log" "$log_dir/karafriends.previous.log"
exec >"$log_dir/karafriends.log" 2>&1

# YouTube downloads stop working when yt-dlp gets old.
timeout 120 "$app_dir/resources/extraResources/ytdlp/yt-dlp" --ignore-config -U &

args=()
if [ -n "$GAMESCOPE_WAYLAND_DISPLAY" ] || [ "$XDG_CURRENT_DESKTOP" = gamescope ]; then
  # Game Mode gives apps an X11 display, whatever the session type says.
  args+=(--ozone-platform=x11)
fi

exec "$app_dir/karafriends" "${args[@]}" "$@"
