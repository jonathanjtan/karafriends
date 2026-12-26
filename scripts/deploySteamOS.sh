#!/bin/bash
# Installs or updates karafriends on a SteamOS device over SSH, from the
# computer that already hosts it, and brings its accounts, proxy settings, people
# and history along. See docs/steamos.md.
#
#   scripts/deploySteamOS.sh deck@<address> [--zip FILE] [--replace-data]
#
# Without --zip it installs the newest Linux build that CI made from master.
# Files the device already has are kept, unless --replace-data is given.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  sed -n '6,9s/^# \{0,1\}//p' "$0" >&2
  exit 2
}

target=
zip=
replace_data=
while [ $# -gt 0 ]; do
  case $1 in
  --zip)
    zip=${2:-}
    [ -n "$zip" ] || usage
    shift
    ;;
  --replace-data) replace_data=1 ;;
  -*) usage ;;
  *)
    [ -z "$target" ] || usage
    target=$1
    ;;
  esac
  shift
done
[ -n "$target" ] || usage

case $(uname) in
Darwin) user_data="$HOME/Library/Application Support/karafriends" ;;
*) user_data="${XDG_CONFIG_HOME:-$HOME/.config}/karafriends" ;;
esac

work=$(mktemp -d)
# One connection for everything, so a password is asked for once.
ssh_options=(-o "ControlPath=$work/ssh" -o ControlMaster=auto -o ControlPersist=60)
remote() { ssh "${ssh_options[@]}" "$target" "$@"; }
finish() {
  ssh "${ssh_options[@]}" -O exit "$target" 2>/dev/null || true
  rm -rf "$work"
}
trap finish EXIT

echo "Connecting to $target"
if [ "$(remote uname -sm)" != "Linux x86_64" ]; then
  echo "$target is not an x86-64 Linux computer." >&2
  exit 1
fi

if [ -z "$zip" ]; then
  # The default repository of gh can be the one this was forked from.
  repo=$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
  # A pull request from a fork can have a branch called master too.
  artifact=$(gh api "repos/$repo/actions/artifacts?name=karafriends-linux-x64&per_page=30" \
    --jq '[.artifacts[] | select((.expired | not) and (.workflow_run
        | .head_branch == "master" and .head_repository_id == .repository_id))][0]
      | select(. != null) | "\(.id) \(.workflow_run.head_sha[:8]) \(.created_at)"')
  if [ -z "$artifact" ]; then
    echo "CI has no Linux build of master. Run its Build workflow, or pass --zip." >&2
    exit 1
  fi
  read -r id commit created <<<"$artifact"
  echo "Downloading the build of $commit from $created"
  gh api "repos/$repo/actions/artifacts/$id/zip" >"$work/artifact.zip"
  unzip -q "$work/artifact.zip" -d "$work"
  zip="$work/karafriends-linux-x64.zip"
fi

echo "Sending the app"
remote 'rm -rf ~/.cache/karafriends-install && mkdir -p ~/.cache/karafriends-install'
remote 'cat >~/.cache/karafriends-install/app.zip' <"$zip"

mkdir -m 700 "$work/data"
for name in config.yaml youtube-cookies.txt people.json scores.json \
  song-history.json song-ranges.json vocal-ranges.json melodies; do
  if [ -e "$user_data/$name" ]; then cp -R "$user_data/$name" "$work/data/"; fi
done
if [ -f "$work/data/config.yaml" ]; then
  # A path on this computer means nothing on the other one, but the file is also
  # found by its name next to config.yaml.
  cookies=$(sed -nE 's/^youtubeCookiesPath: *"?([^"#]*[^"# ])"? *(#.*)?$/\1/p' "$work/data/config.yaml")
  if [ -n "$cookies" ]; then
    if [ -f "$cookies" ]; then cp "$cookies" "$work/data/youtube-cookies.txt"; fi
    sed -i.bak -E 's/^youtubeCookiesPath:.*/youtubeCookiesPath: ""/' "$work/data/config.yaml"
    rm "$work/data/config.yaml.bak"
  fi
else
  echo "There is no config.yaml in $user_data, so no accounts are sent."
fi

if [ -n "$replace_data" ]; then
  echo "Sending accounts and history, and replacing what is there"
  remote 'cd ~/.config && [ ! -d karafriends ] ||
    cp -a karafriends "karafriends.backup-$(date +%Y%m%d-%H%M%S)"'
  existing=--overwrite
else
  echo "Sending accounts and history, and keeping what is there"
  existing=--skip-old-files
fi
# Without these a Mac adds a "._" file for each one that has extra attributes.
tar_options=()
if [ "$(uname)" = Darwin ]; then tar_options=(--no-xattrs --no-mac-metadata); fi
tar ${tar_options[@]+"${tar_options[@]}"} -C "$work/data" -cf - . |
  remote "umask 077; mkdir -p ~/.config/karafriends &&
    tar -C ~/.config/karafriends --no-same-permissions $existing -xf -"

remote 'cd ~/.cache/karafriends-install && unzip -q app.zip &&
  "$(find . -path "*/karafriends-linux-x64/install.sh")"; status=$?
  rm -rf ~/.cache/karafriends-install; exit $status'
