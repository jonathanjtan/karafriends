# Hosting from a SteamOS device

karafriends runs on SteamOS handhelds and other SteamOS computers as an ordinary
app in the Steam library. Docked to a TV, one is a complete karaoke host.

It installs into your home folder, needs no root, and survives SteamOS updates.

## Set up

You need the device, a computer that already hosts karafriends, and both on the
same network or VPN.

1. **Let the computer in over SSH.** On the device, hold the power button and
   switch to Desktop Mode. Open Konsole and run these two commands. The first
   one sets a password for your user, if it has none.

   ```sh
   passwd
   sudo systemctl enable --now sshd
   ```

2. **Connect the device to the VPN that your proxy is on**, if the proxy is on
   one. DAM and JOYSOUND are unavailable without it. The VPN has to start by
   itself, because Game Mode has no screen to start it from.

3. **Install from the computer:**

   ```sh
   scripts/deploySteamOS.sh deck@<address of the device>
   ```

   This needs the GitHub CLI (`gh`), signed in, to download the newest Linux
   build that CI made from `master`. To install a build of your own, pass
   `--zip dist/karafriends-linux-x64.zip`.

4. **Restart Steam**, or go back to Game Mode, so that it shows the artwork.
   karafriends is in the library under Non-Steam.

5. **Start it and pick the microphones** in the sidebar's settings. They are the
   one thing that can't be brought along, because every computer names them
   differently.

Run the same command again to update. It refuses while karafriends is running.

## What it brings along

From the computer's karafriends folder (see [configuration](configuration.md)):
`config.yaml` with the accounts and the proxy, the YouTube cookies, people,
scores, song history, vocal ranges and guide melodies. They travel over SSH and
are readable only by your user on the device.

Files that the device already has are kept, so an update never touches its own
history. `--replace-data` replaces them, and first copies the old folder to
`~/.config/karafriends.backup-<date>`.

Phones will ask who is using them once, because the address is new to them.
Everybody can pick themselves from the list.

## What is different on SteamOS

- **The phone page is on port 8090.** Steam's own debugger uses 8080, and Decky
  Loader turns it on. The installer changes `remoconPort` only if it is 8080. The
  QR code always has the right one.
- **Pop-out windows are not offered in Game Mode**, which shows one window at a
  time. They are there in Desktop Mode. Most settings are also on the phone page.
- **Downloaded songs are kept for two weeks**, in `~/.cache/karafriends/tmp`.
  Elsewhere the system empties that folder.
- **yt-dlp updates itself** each time the app starts, because YouTube downloads
  stop working with an old one.

## Display, sleep and controls

- karafriends asks Steam to keep the screen on. Steam does that since its
  October 2026 update. If the device still goes to sleep, turn off sleep while
  plugged in, in Steam's settings.
- Use a charger. For a TV with more than 1080p, set the game's resolution to
  Native, under Properties > Game Resolution.
- To move the pointer in Game Mode, hold the Steam button and use the right
  stick or trackpad. The right trigger clicks. Moving the pointer shows the
  button for the sidebar.
- To quit, press the Steam button and pick Exit game.

## When something is wrong

| What you see                              | What to do                                                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Can't reach the proxy" on the TV         | The device is not on the VPN, or the proxy is off. karafriends tries again every 15 seconds.                                                                                                |
| Phones can't open the page                | They have to be on the same WiFi, and a guest network often keeps devices apart. SteamOS's own firewall lets ports above 1023 through.                                                      |
| The app closes at once, or a song fails   | Read `~/.local/state/karafriends/karafriends.log`. The log of the run before is `karafriends.previous.log`. The logs of single downloads are in `~/.cache/karafriends/tmp/karafriends_tmp`. |
| The installer could not add it to Steam   | In Desktop Mode, find karafriends in the application menu, right-click it and pick Add to Steam. Then deploy again for the artwork.                                                         |
| Scores are off, though the singing is not | The delay from microphone to score differs per computer. Measure it with `scripts/measureMicLatency.mjs` and set `micLatencyCalibrationMs`.                                                 |

## How it works

`packager.js` adds the files in `linuxTools/` to the Linux package:
`install.sh` copies the package to `~/.local/share/karafriends` and adds it to
Steam, and `karafriends.sh` starts it. The launcher removes the libraries that
Steam loads into everything it starts, uses X11 in Game Mode, and moves the temp
folder out of `/tmp`, which is in memory on SteamOS.

Without a second computer, unzip the Linux package on the device, run its
`install.sh`, and fill in `~/.config/karafriends/config.yaml` by hand.
