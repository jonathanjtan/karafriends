# Configuration

Karafriends reads a single YAML file, `config.yaml`, the first time it
starts. If the file doesn't exist, it's created with safe defaults, but
several fields contain placeholders like `YOUR_USERNAME_HERE` that you
must fill in before features depending on them work.

## Where the file lives

It's stored in Electron's per-user "userData" folder, which varies by
operating system:

| OS      | Path                                                    |
| ------- | ------------------------------------------------------- |
| Windows | `%APPDATA%\karafriends\config.yaml`                     |
| macOS   | `~/Library/Application Support/karafriends/config.yaml` |
| Linux   | `~/.config/karafriends/config.yaml`                     |

If you delete the file, the next run will recreate it from defaults.

Note that in **development** (`yarn run-dev`), Electron's userData folder
is the generic `Electron` directory instead (e.g.
`~/Library/Application Support/Electron/` on macOS), so the dev app reads
its `config.yaml`, and companion files like `youtube-cookies.txt`, from
there, not from the `karafriends` folder.

karafriends reads the file once, at startup. If a newer version has added
settings, it appends them with their defaults and leaves the rest of the file,
comments included, as you wrote it. A setting with a value of the wrong kind is
ignored, and a file that can't be parsed at all is left untouched while the
defaults apply. Either way a dialog on the TV says what was ignored.

## Fields

All fields are defined in [src/common/config.ts](../src/common/config.ts).

### Song-source credentials

| Field              | Default              | Meaning                                                   |
| ------------------ | -------------------- | --------------------------------------------------------- |
| `damUsername`      | `YOUR_USERNAME_HERE` | DAMtomo account user code. Required to queue DAM songs.   |
| `damPassword`      | `YOUR_PASSWORD_HERE` | DAMtomo account password.                                 |
| `joysoundEmail`    | `YOUR_EMAIL_HERE`    | JOYSOUND account email. Required to queue JOYSOUND songs. |
| `joysoundPassword` | `YOUR_PASSWORD_HERE` | JOYSOUND account password.                                |

You need a real account with each service. YouTube and Niconico work
without any credentials.

If you only have one set of credentials, that's fine; searches against
the other service just won't return results.

### Playback behaviour

| Field               | Default | Meaning                                                                                                                        |
| ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `useLowBitrateUrl`  | `false` | If true, fetch the lower-bitrate stream from DAM. Useful on flaky connections.                                                 |
| `paxSongQueueLimit` | `1`     | How many songs a single non-admin guest is allowed to have queued at once. 0 means no limit. "pax" = guest. Admins are exempt. |

### Networking

| Field         | Default | Meaning                                                                                                          |
| ------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| `devPort`     | `3000`  | Port the dev static server runs on. Only relevant in development.                                                |
| `remoconPort` | `8080`  | Port the Electron main process serves the remocon and `/graphql` on. This is the port guests' phones connect to. |

The QR code on the TV holds this computer's LAN address plus `remoconPort`, so
if you change `remoconPort` your QR code changes automatically. The Hostname
setting in the sidebar can put `karafriends.local` (via mDNS) or another
address of this computer in it instead.

### Outbound HTTP proxy

These let karafriends route its DAM and JOYSOUND traffic through an HTTP
proxy. `yt-dlp` downloads from YouTube and Niconico go direct. Most users
leave `proxyEnable` false.

| Field         | Default           | Meaning              |
| ------------- | ----------------- | -------------------- |
| `proxyEnable` | `false`           | Master switch.       |
| `proxyHost`   | `PROXY_HOST_HERE` | Hostname or IP.      |
| `proxyPort`   | `1234`            | Port.                |
| `proxyUser`   | `PROXY_USER_HERE` | HTTP Basic username. |
| `proxyPass`   | `PROXY_PASS_HERE` | HTTP Basic password. |

The Electron window's session, the main process's DAM and JOYSOUND
requests, and `ffmpeg`'s DAM downloads use the proxy. Local addresses
(RFC1918 ranges) bypass it in the window's session, so the remocon traffic
over your LAN is unaffected.

### YouTube cookies (age-restricted videos)

| Field                | Default | Meaning                                                                                           |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `youtubeCookiesPath` | `""`    | Path to a Netscape-format `cookies.txt` with youtube.com cookies, passed to yt-dlp (`--cookies`). |

Some YouTube videos are age-restricted (the official 夜に駆ける MV, for
example) and yt-dlp can't download them anonymously. The download fails
with "Sign in to confirm your age" and, for JOYSOUND songs, the app falls
back to the default karaoke video. Providing logged-in YouTube cookies
fixes this, and also helps with YouTube's "confirm you're not a bot"
walls.

When the field is empty (the default), karafriends still looks for a file
named `youtube-cookies.txt` sitting next to `config.yaml`, so dropping the
file there is all you need to do. The file is re-checked on every
download, so no restart is needed after adding or refreshing it.

**How to generate the file:**

1. Use a **throwaway Google account**, not your real one. YouTube can
   flag or ban accounts whose cookies are used for automated downloads.
2. Open a **private/incognito window**, log into youtube.com with that
   account, and confirm your age once if prompted.
3. Export the cookies for youtube.com in Netscape format using a browser
   extension, either "Get cookies.txt LOCALLY" (Chrome) or "cookies.txt"
   (Firefox). Alternatively, with the browser still open, run
   `yt-dlp --cookies-from-browser chrome --cookies youtube-cookies.txt --skip-download <any video URL>`
   to dump them from the browser profile.
4. **Close the private window immediately after exporting** and don't log
   into that account in a browser again. YouTube rotates the session
   cookies of an active browser session, which invalidates the export
   within minutes; cookies from a closed session keep working for a long
   time.
5. Save the file as `youtube-cookies.txt` next to `config.yaml` (see the
   paths table above), or anywhere else with `youtubeCookiesPath` set.

The file must stay **writable**: yt-dlp writes back any cookies YouTube
rotates during a download. If age-restricted downloads start failing
again months later, re-export the file the same way.

This file is the only way to give yt-dlp cookies. The app ignores the config
file of your own yt-dlp installation, if you have one.

### Scoring calibration

| Field                     | Default | Meaning                                                                                                                                                                                                              |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `micLatencyCalibrationMs` | `80`    | How late a sung note reaches the scorer, in milliseconds, without the output latency that the app measures itself. Affects every score, never playback. Measure it per machine with `scripts/measureMicLatency.mjs`. |
| `pitchProbeEnabled`       | `false` | Log every accepted pitch sample, for that script.                                                                                                                                                                    |
| `micGateProbeEnabled`     | `false` | Log every frame from every microphone with the mic gate's verdict, for tuning the gate. A few MB per song.                                                                                                           |

Both logs go to `probe-logs/probe-<date>.log` next to `config.yaml`.

### Admin and moderation

| Field            | Default | Meaning                                                                                                                                |
| ---------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `adminNicks`     | `[]`    | List of remocon nicknames considered admin.                                                                                            |
| `adminDeviceIds` | `[]`    | List of stable device IDs considered admin.                                                                                            |
| `supervisedMode` | `false` | When true, non-admins can only control and remove songs they queued themselves, and can't change the room settings or clear the queue. |

The remocon assigns each phone a random "deviceId" on first visit and
stores it in localStorage so it stays stable. The user types a nickname
themselves. Either can identify an admin, depending on how strict you
want to be. Nicknames are easy to spoof, deviceIds aren't.

Turn on `supervisedMode` and name at least one admin if guests should not be
able to skip each other's songs. With it off, everybody can, whether or not
there are admins. The phone hides or locks the controls, and the app also
refuses the request in case the page was out of date. It takes the phone's word
for who is using it, so this prevents mistakes, not deliberate misuse. With
supervised mode off, being an admin only lifts the queue limit, and allows
queueing at the head of the queue (shift-click the queue button) and deleting
accounts.

## Environment overrides

A couple of fields can be overridden via environment variables. These
exist so the test suite can run multiple instances of karafriends on
different ports simultaneously:

| Variable                   | Overrides     |
| -------------------------- | ------------- |
| `KARAFRIENDS_DEV_PORT`     | `devPort`     |
| `KARAFRIENDS_REMOCON_PORT` | `remoconPort` |

You probably never need these as a normal user.

## Example config.yaml

A minimal but functional configuration with a DAM account and a single
admin:

```yaml
useLowBitrateUrl: false
paxSongQueueLimit: 2
devPort: 3000
remoconPort: 8080

damUsername: "12345678"
damPassword: "hunter2"

joysoundEmail: "YOUR_EMAIL_HERE"
joysoundPassword: "YOUR_PASSWORD_HERE"

adminNicks:
  - "alice"
adminDeviceIds: []
supervisedMode: false

proxyEnable: false
proxyHost: "PROXY_HOST_HERE"
proxyPort: 1234
proxyUser: "PROXY_USER_HERE"
proxyPass: "PROXY_PASS_HERE"

youtubeCookiesPath: ""
```

Note that JOYSOUND credentials are left as placeholders here. JOYSOUND
search will fail at the API level but the rest of the app remains
fully functional.
