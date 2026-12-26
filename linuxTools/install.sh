#!/bin/bash
# Installs or updates karafriends on SteamOS for the current user, and adds it to
# Steam. Needs no root. Run it from the unpacked karafriends-linux-x64 folder.
# See docs/steamos.md.
set -euo pipefail

source_dir=$(dirname "$(realpath "$0")")
app_dir="$HOME/.local/share/karafriends"
config_dir="${XDG_CONFIG_HOME:-$HOME/.config}/karafriends"
desktop_file="$HOME/.local/share/applications/karafriends.desktop"
steam_dir="$HOME/.local/share/Steam"

if [ "$(id -u)" = 0 ]; then
  echo "Run this as your own user, not as root." >&2
  exit 1
fi
if [ "$source_dir" = "$app_dir" ]; then
  echo "Run the install.sh of the new version, not the installed one." >&2
  exit 1
fi
# Replacing the app while it runs would stop the party.
if pgrep -f "^$app_dir/karafriends( |\$)" >/dev/null; then
  echo "karafriends is running. Quit it and try again." >&2
  exit 1
fi

echo "Copying the app to $app_dir"
mkdir -p "$(dirname "$app_dir")" "$(dirname "$desktop_file")" "$config_dir"
rm -rf "$app_dir.new" "$app_dir.old"
cp -a "$source_dir" "$app_dir.new"
if [ -d "$app_dir" ]; then mv "$app_dir" "$app_dir.old"; fi
mv "$app_dir.new" "$app_dir"
rm -rf "$app_dir.old"

# Steam's own debugger, which Decky Loader turns on, listens on 8080.
config="$config_dir/config.yaml"
if [ ! -f "$config" ]; then
  (umask 077 && echo "remoconPort: 8090" >"$config")
elif grep -qE '^remoconPort: *"?8080"? *(#.*)?$' "$config"; then
  sed -i -E 's/^remoconPort: *"?8080"?/remoconPort: 8090/' "$config"
fi
chmod 600 "$config"

cat >"$desktop_file" <<DESKTOP
[Desktop Entry]
Type=Application
Name=karafriends
Comment=Karaoke
Exec=$app_dir/karafriends.sh
Icon=$app_dir/icon.png
Categories=AudioVideo;
Terminal=false
DESKTOP
chmod +x "$desktop_file"

# Prints the id Steam gave the shortcut, for each account that has one.
shortcuts() {
  python3 -I - "$steam_dir" <<'PYTHON'
import glob, re, struct, sys

for path in glob.glob(sys.argv[1] + "/userdata/*/config/shortcuts.vdf"):
    with open(path, "rb") as file:
        data = file.read()
    # Each entry starts with its id: a 0x02 byte, the key, and four bytes. The
    # name follows, as a 0x01 byte, the key and the text.
    for match in re.finditer(
        rb"\x02appid\x00(.{4})\x01appname\x00karafriends\x00", data, re.S | re.I
    ):
        account = path[: -len("/shortcuts.vdf")]
        print(struct.unpack("<I", match[1])[0], account)
PYTHON
}

if [ -z "$(shortcuts)" ]; then
  if command -v steamos-add-to-steam >/dev/null && pgrep -x steam >/dev/null; then
    echo "Adding karafriends to Steam"
    steamos-add-to-steam "$desktop_file" >/dev/null 2>&1 || true
    for _ in {1..20}; do
      [ -n "$(shortcuts)" ] && break
      sleep 0.5
    done
  fi
fi

if [ -z "$(shortcuts)" ]; then
  echo "Could not add karafriends to Steam from here. In Desktop Mode, find"
  echo "karafriends in the application menu, right-click it and pick Add to Steam."
  echo "Then run this again for the artwork."
else
  shortcuts | while read -r id account; do
    mkdir -p "$account/grid"
    cp "$app_dir/steam-art/capsule.png" "$account/grid/${id}p.png"
    cp "$app_dir/steam-art/header.png" "$account/grid/${id}.png"
    cp "$app_dir/steam-art/hero.png" "$account/grid/${id}_hero.png"
    cp "$app_dir/steam-art/logo.png" "$account/grid/${id}_logo.png"
  done
  echo "karafriends is in the Steam library, under Non-Steam."
fi

# Prints a setting, without the quotes and the comment it may have.
setting() {
  sed -nE "s/^$1: *\"?([^\"#]*[^\"# ])\"? *(#.*)?\$/\1/p" "$config"
}
if [ "$(setting proxyEnable)" = true ]; then
  if timeout 5 bash -c '</dev/tcp/"$0"/"$1"' \
    "$(setting proxyHost)" "$(setting proxyPort)" 2>/dev/null; then
    echo "The proxy answers."
  else
    echo "The proxy does not answer, and DAM and JOYSOUND need it. If it is on a"
    echo "VPN such as Tailscale, connect this device to it."
  fi
fi

if grep -q YOUR_USERNAME_HERE "$config" || ! grep -q '^damUsername:' "$config"; then
  echo "There are no DAM or JOYSOUND accounts yet. Fill in $config,"
  echo "or send them from another computer with scripts/deploySteamOS.sh."
fi
