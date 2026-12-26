# CLAUDE.md

Guidance for Claude Code (and humans) working in this repo. Read this first;
it covers the workflow, architecture, and the gotchas that aren't obvious
from the code.

## What this is

karafriends is an Electron karaoke app. It pulls songs from two commercial
Japanese karaoke services, **DAM** (dkwebsys/minsei APIs) and **JOYSOUND**
(joysound.com), plus YouTube and Niconico, and plays them on a "renderer"
big-screen display driven by a phone-based "remocon" (remote control) web UI.
Mic input is pitch-tracked and scored against a guide melody with an
on-screen piano roll.

## Repository & workflow

- **Commits**: Conventional Commits, small and focused. End commit messages
  with Co-Author attributions.
  - On **Windows PowerShell**, pass multi-line messages via `git commit -F
<file>`. Inline here-strings mangle apostrophes/quotes and split the
    message into bogus pathspecs. Write the message to a scratch file and
    `-F` it. (macOS/Linux shells handle multi-line `-m` fine.)
- **lint-staged** (Husky pre-commit) runs prettier + tslint --fix on staged
  files. Expect it to reformat your edits (import order, multi-line wrapping)
  during the commit. That's intentional, keep it.

## Dev environment (macOS / Windows / Linux)

Package manager is **Yarn (Berry) with PnP**, so there is **no `node_modules`**.

### Toolchain prerequisites

- **`xvfb`** on Linux, only for the browser tests on a machine without a
  display.

Platform notes:

- **macOS**: the native addon uses **CoreAudio via `cpal`**, so do **not** pass
  `--features asio`. Build the addon for your arch with
  `CARGO_ARGS="--target aarch64-apple-darwin"` (or `x86_64-apple-darwin`).
- **Windows**: Node often isn't on PATH from Git Bash / PowerShell (it lives
  at `C:\Program Files\nodejs`). Prefix commands:
  ```sh
  # PowerShell
  $env:PATH = "C:\Program Files\nodejs;$env:PATH"; corepack yarn <script>
  # Git Bash
  export PATH="/c/Program Files/nodejs:$PATH"; corepack yarn <script>
  ```
  Windows can additionally opt into the **ASIO** low-latency audio backend
  with `CARGO_ARGS="--features asio"` (requires Steinberg's ASIO SDK, see
  `docs/windows-dev-setup.md`).
- **Linux**: install `libasound2-dev` first; `cpal` uses ALSA.

### Commands

- `corepack yarn run-dev`: full dev build + launch. Serves the built
  renderer+remocon bundles on :3000 via a static file server
  (`scripts/devStaticServer.mjs`), kept fresh by `parcel watch`, then launches
  the Electron app; the GraphQL/remocon server listens on **:8080**. The
  Electron window pops up on the dev machine's screen. (No HMR, so reload the
  page after a change. `parcel watch` + a static server is used instead of
  `parcel serve` because `parcel serve`'s multi-target HMR build hoists bundles
  to the server root and serves a layout inconsistent with the on-disk build,
  which whitescreens the remocon behind the `/remocon/`-prefixing reverse
  proxy.)
- `corepack yarn build-prod`: production build (relay + native + parcel). It
  empties `build/prod` first.
- `corepack yarn package-prod`: packages a platform-native bundle under
  `dist/` (+ `.zip`): `karafriends-win32-x64/` (`.exe`) on Windows,
  `karafriends-darwin-<arch>/karafriends.app` on macOS, `karafriends-linux-x64/`
  on Linux. Pass `PACKAGER_ARCH` (e.g. `arm64`) to cross-target.
  - **It does NOT compile. Run `build-prod` first, every time.**
    `package-prod` is only `node ./packager.js`; it packages whatever already
    sits in `build/prod/`, with no warning however stale that is. Example
    failure mode: a stale `build/prod` predates a proxy fix, so DAM login
    escapes the proxy and 403s, and both services read unavailable in the
    packaged app while the identical source is available under `run-dev`.
    That symptom does not point at the build. When a packaged app misbehaves
    in a way `run-dev` does not, check `build/prod/main_/index.js`'s
    timestamp before debugging anything else, and grep both bundles for a
    string you know you just added.
  - **macOS signing/notarization is opt-in**: `packager.js` only code-signs +
    notarizes when `NOTARIZATION_KEY_PATH` is set (the release CI sets it).
    Without it you get an **unsigned `.app` that runs locally**, exactly what
    you want for your own machine. A distributable build needs the Developer ID
    cert + notarization key.
  - **Windows**: the packaged `karafriends.exe` must not be running. It locks
    `dist` and packaging fails with EBUSY. Close it first
    (`Stop-Process -Name karafriends -Force`), or run package-prod in a loop
    that waits for the process to exit.
- `corepack yarn build-relay-dev` / `build-relay-prod`: regenerate Relay
  `__generated__` artifacts. **Required after any change to
  `src/common/schema.graphql` or any `graphql` tagged document.** `__generated__`
  is gitignored.

- `scripts/deploySteamOS.sh deck@<address>`: installs the newest Linux build
  that CI made from `master` on a SteamOS device over SSH, with this computer's
  accounts, proxy settings and history. `--zip` takes a local package instead.
  `linuxTools/` holds the launcher and installer that `package-prod` adds to the
  Linux package. See `docs/steamos.md`.

### Typecheck baseline and unit tests

`corepack yarn tsc --noEmit -p tsconfig.json` is **clean**. The baseline was
cleared to **0 errors** (commit `d5f97f89`). When typechecking a change,
confirm the count is still 0 and that you haven't introduced any errors in
files you touched. `corepack yarn typecheck` is the same thing, and CI runs it.

`corepack yarn test:unit` runs `src/**/*.test.ts` on Node's own test runner,
with no bundler: a tested module's imports need explicit `.ts` extensions, and
it can't import Electron or anything that does.

### Browser tests

`corepack yarn test:wdio` runs the real app against a throwaway profile, drives
the TV and the phone page, and needs no account or proxy. It tests what is in
`build/dev`, so run `build-dev` first. The Linux CI job runs it. Set
`KARAFRIENDS_WDIO_SAFARI=1` on a Mac to add the iPhone simulator, and
`CHROME_BIN` / `CHROMEDRIVER_BIN` to use a local Chrome instead of a download.

### Kill / restart

The dev app owns port **:8080**, so kill whatever is listening there before
relaunching.

### Gotchas that will waste your time

- **Running the app without `run-dev` breaks ffmpeg/yt-dlp.** Launching via
  `yarn node electron.js build/dev/main_/index.js` directly makes
  `app.getAppPath()` resolve to Electron's bundled `resources` dir instead of
  the repo, so `extraResourcesPath` in `videoDownloader.ts` points at a
  nonexistent ffmpeg/yt-dlp and every spawn ENOENTs. Fine for hitting pure
  GraphQL resolvers with curl; not fine for anything that shells out. Use the
  real `run-dev` for download/compose work.
- **An unhandled promise rejection anywhere in `main` kills the WHOLE app.**
  `main/index.ts` registers `process.on("unhandledRejection", …)` (and
  `uncaughtException`) handlers that call `process.exit(1)`. So a rejected
  promise with no `.catch()`, including one that rejects _after_ a resolver
  has already returned (fire-and-forget downloads, predownloads,
  subscriptions), takes down the GraphQL server, the queue, and the
  renderer, not just the one request. **Every async path in `main` must
  terminate in a `.catch()`.** The `DamQueueItem.streamingUrls`/`scoringData`
  read resolvers and the `queueDamSong` queue-time predownload model the
  guard. A throw inside a child process, stream or timer callback counts too:
  no `.catch()` covers it, so it needs its own `try`.
- **Files that must survive go through `src/common/persistedFile.ts`.**
  `writeFileAtomic` can't leave a half-written file behind, and `readJsonFile`
  sets an unreadable one aside instead of throwing, which for `queue.json` used
  to stop every launch.
- **Renderer file URLs are `karafriends://local/<file>`**, not
  `karafriends://<file>`. The scheme is a standard one, and Chromium lowercases
  the host of those, which breaks YouTube ids.
- **Stray `null` in `queue.json`** (fixed): `saveDb`
  used to prepend `db.currentSong` unconditionally, so every idle-time save
  persisted a leading `null` in `songQueue`, breaking `queue` queries on the
  next launch until the first `popSong` shifted it out. `saveDb` now filters
  it (and resets `playbackState` to WAITING, since a stale persisted PLAYING left
  the renderer BGM-less on relaunch), and `loadDb` heals old files on load,
  so no manual `queue.json` deletion is needed anymore.
- **Lazy queries on the phone: `useRetryableLazyLoadQuery` inside
  `withLoader`.** A failed `useLazyLoadQuery` throws, and with no error
  boundary above it that blanks the whole remocon. `withLoader` puts a
  `QueryErrorBoundary` and a `Suspense` around its children, so a failure shows
  an inline "Try again". That button only works through
  `useRetryableLazyLoadQuery`: Relay caches the error, and a plain
  `useLazyLoadQuery` throws it again without sending anything. Something
  optional on a page (a hint, a badge) needs its own pair, or it holds up or
  replaces the page.
- **A route's page is reused when only its param changes** (song A to song B).
  Any page that keeps state per song needs `KeyedByParams` around it in
  `remocon/App.tsx`, or B's page still shows, and queues, A's video.
- **A fresh headless browser gets the "who are you" screen, not the remocon.**
  Pre-seed `localStorage.nickname` + `localStorage.deviceId`.
- **Remocon whitescreen with NO console error and NO GraphQL request = a
  serve/proxy bug, not app code.** Before reading a single React file, run the
  30-second check: `curl -s -o /dev/null -w '%{content_type}\n'
http://localhost:8080/remocon.<hash>.js` (hash from `curl -s
http://localhost:8080/ | grep -oE 'remocon\.[a-z0-9]+\.js'`). If it's
  `text/html` instead of `application/javascript`, the `<script>` is being fed
  an HTML page so the bundle never runs. `#root` stays empty, nothing throws.
  Two known causes: a reverse-proxy filename collision and a
  `parcel serve` multi-target collision; both, plus the fast diagnostic, are
  written up in `docs/dev-server-investigation.md`. Read that first.
- **`run-dev` and the packaged app read DIFFERENT `config.yaml` files.**
  `config.ts` resolves `app.getPath("userData")`, which in dev derives from the
  _executable_ name, so `run-dev` reads
  `~/Library/Application Support/`**`Electron`**`/config.yaml` (Windows:
  `%APPDATA%\Electron\`, Linux: `~/.config/Electron/`) while the packaged app
  reads the `karafriends/` one. Configure one and the other silently keeps its
  **defaults**, and `config.ts` writes a fresh default file on first
  launch so it looks configured. The tell: the service health check reports
  **both** DAM and JOYSOUND unreachable under `run-dev` while the packaged app
  is fine. `proxyEnable` is still `false` there, so every login goes out
  un-proxied into the geo-block (see "DAM specifics"). Keep the proxy block and
  the credentials in sync across both, and remember the file is only read at
  startup, so restart after editing.
- **Scratch scripts that import repo deps must live inside the repo.** PnP
  only resolves packages for files under the project root. To use e.g.
  `youtubei.js` from a throwaway script, drop the `.cjs` into the repo dir and
  run it with `corepack yarn node ./script.cjs`, don't run it from an external
  scratch dir.

### Preview tooling for the remocon

Drive the remocon through the launch.json entry **`karafriends-remocon-via-app`**
(TCP proxy :3002 → app :8080), or **`karafriends-remocon-local-build`** (:3006)
when another checkout owns :8080. Skip the device gate with
`localStorage.setItem('deviceId', 'claude-preview-dev')`, then reload. Setup
details, the preview tools' screenshot limits, and exact-resolution captures
are in the **`remocon-preview`** skill; load it before driving the remocon.

## The temp/cache dir

Everything downloaded/composited lives in a `karafriends_tmp/` folder under
the OS temp dir (`app.getPath("temp")`), so **Windows**
`%LOCALAPPDATA%\Temp\karafriends_tmp\`, **macOS** `$TMPDIR/karafriends_tmp/`
(under `/var/folders/…/T/`), **Linux** `/tmp/karafriends_tmp/`. On SteamOS the
launcher moves it to `~/.cache/karafriends/tmp/karafriends_tmp/`, because `/tmp`
is in memory there, and deletes songs after two weeks:

- `queue.json`, the persisted NotARealDb (see below). **This dir is swept on
  reboot** (macOS wipes `/var/folders/…/T/` at boot), which loses anything
  not mirrored elsewhere, including the room's whole song history and every
  cached composite. The composites are a cache and re-download; the history
  isn't, so `songHistory` is mirrored to `<userData>/song-history.json` and
  the two are merged (union, keyed by typename+songId+timestamp) in `loadDb`.
  Same reasoning as `people.json` and the score cards. Nothing else in here
  survives a sweep, so don't put durable state in this dir.
- `reading-cache.json`, the persisted name→reading (yomi) cache backing the
  helper romaji. Entries are `{yomi, canonical}` keyed by an NFKC-normalized
  name; `canonical` (from DAM's curated readings) beats a kuromoji guess and
  is never downgraded. Debounce-saved, loaded at startup. Delete it to force
  every reading to be re-derived. See the yomi resolution path in
  `graphql.ts` (`toYomi`/`primeDamReadings`/`pushSongToQueue` snapshot).
- `joysound-<songId>-<suffix>.mp4`, the composited Joysound video. Suffix is the
  YouTube video id (or `default` for the built-in JOYSOUND video, or
  `<ytid>-nosync` when video sync is disabled). **Delete the relevant
  composite when changing sync/compose logic**, or the app serves the stale
  cached file instead of recompositing.
- `joysound-<songId>-melody.bin`, extracted guide-melody scoring data.
  **Mirrored to `<userData>/melodies/`** and restored from there when the temp
  copy has expired, so a sweep costs a file copy rather than a re-extraction.
  Same reasoning as `song-history.json`: this dir is swept by age (~3 days),
  not only on reboot, and a melody can't be reconstructed without re-fetching
  the song.
- `joysound-<songId>.joy_02`, the telop (lyrics/timing) blob.
- `yt-<ytid>.log`, `joysound-<songId>.log`, the yt-dlp / ffmpeg logs. Read
  these first when a download or compose fails.
- `<damId>-<idx>.mp4`, `dam-<damId>.log`, DAM predownloads.

## Architecture

See `docs/architecture.md` for the architecture tour.

GraphQL on **:8080** is **POST-only** (Apollo CSRF protection); it also serves
graphql-ws subscriptions over WebSocket. The remocon talks to it; in dev,
non-GraphQL requests are reverse-proxied to the Parcel dev server. A WebSocket
opened by a page from another site is refused (`main/webSocketOrigin.ts`), so a
proxy in front of the app has to pass the `Host` or `X-Forwarded-Host` header on.

### Synced settings (`NotARealDb` + `src/common/settings/`)

Room-wide settings are a query + mutation + subscription trio on
`db: NotARealDb` in `main/graphql.ts`, exposed to clients through shared hooks.
**Surface a setting in the UI only through the manifest in
`src/common/settings/`, never by editing each settings screen.** The recipe,
the hooks' retry/reconnect plumbing to copy, and the manifest rules are in the
**`synced-settings`** skill; load it before adding or changing a setting.

### Key subsystems

Subsystem deep-dives live next to their code and load automatically when you
work in those directories: **`src/common/CLAUDE.md`** (JOYSOUND video pipeline,
YouTube MV auto-picker, video ↔ karaoke sync, guide melody) and
**`src/renderer/CLAUDE.md`** (piano roll, sidebar + pop-out windows, BGM).

These stay here. The first two are whole-app contracts, the third spans
`scripts/`, `main/`, and `remocon/`:

- **Queue advance is callback-chained with no self-healing**: songs advance
  only via media events → `pollQueue` → mutation callbacks in
  `renderer/Player.tsx`. One broken link (e.g. a song-start path that never
  reaches `play()` and so never fires `ended`/`error`, like the uncaught JOYSOUND
  telop fetch used to be one) wedges the whole app: `playbackState` stuck on
  PLAYING, stale "Now Playing", no BGM, silent room until relaunch. Every
  song-start path must terminate in `play()` or `pollQueue()` (`.catch`
  included), and a poll watchdog in Player (PLAYING + video never started +
  no pop/hold in flight → resume the queue) backstops anything missed.
  A TV page that has just loaded asks for its first song with
  `popSong(resume: true)`: after a reload or crash that returns the song that was
  playing, and Player starts it a few seconds before the last reported position.
- **Service health** (`serviceHealth` / `recheckServiceHealth`): live
  DAM/JOYSOUND reachability check (periodic + per-song-transition + manual
  "Check now"). With a proxy configured that doesn't answer, neither service is
  tried, `proxyReachable` is false, and the check repeats every 15s. Gate the
  per-song trigger on a **real** song transition. The Player polls `popSong`
  every ~5s while idle, which will otherwise hammer the services.
- **Merged search** (`searchSongs` / `searchArtists`): one search covers both
  catalogs. Each leg is the same per-service search as before, run under
  `Promise.allSettled` so a catalog that 403s lands in `unavailableSources`
  (an inline notice + a disabled filter chip) instead of failing the query;
  results are round-robined and then `titleMatchTier`-sorted, so a tier's rows
  alternate services rather than arriving in two blocks. Node `id` must stay
  **source-qualified** (`"DAM:1234"`) or Relay's store merges the catalogs'
  overlapping numeric ids into one record. The per-service fields still exist
  for anything wanting one catalog.
- **Search cursors carry a keyword, not just an offset** (base64 JSON; one
  position per catalog for the merged search). Two reasons, both of which
  produced a wrong second page before. The catalogs count from different
  origins: DAM rows from 0, JOYSOUND rows from **1**, whose argument reads
  like a page number and is not, so treating it as one re-serves page 1
  shifted by a row. And a romaji query is really searched as a _kana reading_
  of itself (`searchWithRomajiFallback`, first page only), so resuming the
  literal keyword re-runs the search that found nothing: a full first page
  followed by an empty second one. The fallback reports its
  `effectiveKeyword` and the cursor carries it.
- **Remocon lyrics mirror** (`common/telopLayout.ts`, `renderer/lyricsMirror.ts`,
  `remocon/components/NowPlayingLyrics`): the lyrics button in the control
  bar's now-playing row (JOYSOUND songs only; DAM burns its lyrics into the
  video) opens a panel that draws the TV's telop on the phone, in sync.
  The TV stays the source of truth: JoysoundRenderer turns its parse into a
  serializable `TelopLayout` (glyphs, furigana, romaji exactly as segmented,
  colors, scroll events) and draws _from that_. It also posts the layout to
  main (`publishSongTelop`, keyed by `queueItemKey` so a late parse can't land
  on the next song). The phone draws the same layout with the same functions,
  so it gets the romaji without shipping kuromoji. **Change how the TV draws
  telop only inside `telopLayout.ts`**, or the phone stops matching, with no
  error surfaced. That includes _where rows go_: the reading guides above and
  below each line (`joysoundTopAnnotation` / `joysoundBottomAnnotation`, room
  settings, each furigana / romaji / off) ride in the layout as
  `annotations`, and `placeTelopRows` spreads JOYSOUND's 94-unit rows apart
  when a bottom guide would otherwise sit on the next line's furigana (and
  compresses them under the piano roll on the TV). Both surfaces place rows
  through it; the TV re-lays the playing song out on a guide change and
  republishes, so the phone never reads the setting itself.
  A song can also be **queued with its own pair** (`topAnnotation` /
  `bottomAnnotation` on `JoysoundQueueItem`). There is still only one place
  anything reads the guides from: `popSong` lends the room's settings to such
  a song and takes them back when it ends
  (`applyJoysoundAnnotationOverride` / `releaseJoysoundAnnotationOverride`),
  which is why changing them live mid-song still works. Two rules keep that
  honest: a change made during the song is deliberate, so release only
  restores a row still showing exactly what was lent, and `loadDb` hands
  them back on launch, since a song killed mid-play has no ending left to
  release them.
  The extraction was verified pixel-identical against the pre-refactor
  renderer with a Chrome harness (`.claude/telop-harness/compare.mjs`).
  Sync: Player reports `video.currentTime` stamped with `Date.now()` on every
  media event plus a 2s heartbeat (`reportPlaybackClock`); the phone maps its
  clock onto main's NTP-style (`useServerClockOffset`, best-RTT of a burst,
  re-burst on a clock step) and extrapolates. Measured against the TV with a
  phone clock skewed 7s (`.claude/telop-harness/sync.mjs`): under 1ms,
  through seeks and pauses. That phone was on this machine; over WiFi the
  error is bounded by half the best round trip, a few ms. The layout is
  60-80kb of JSON, hence `express.json({ limit })` on `/graphql`.
- **Remocon piano roll mirror** (`common/pianoRoll/`, `renderer/pianoRollMirror.ts`,
  `remocon/components/NowPlayingLyrics/PianoRollCanvas.tsx`): the same panel
  also draws the big screen's piano roll above the lyrics, off the same clock.
  Same contract as the telop, so the same rule applies: **the roll is drawn in
  exactly one place, `common/pianoRoll/`** (geometry, the four GL programs, and
  the `PianoRollScene` both surfaces build), and the TV is the source of truth
  for what it draws. Two payloads, because they have different shapes:
  - The **layout** (`publishSongPianoRoll` → `currentSongPianoRoll`) is one
    snapshot per song, keyed by `queueItemKey` like the telop: notes with
    `pitchShiftSemis` already folded in, the free-time bands, and the vertical
    window. The phone never sees the scoring blob, so a key change reaches it
    as a republished layout rather than as something to recompute.
  - The **sung-pitch trail** (`publishPitchTrace` → `pitchTraceChanged`) is a
    stream, ~10Hz, and main stores none of it; a phone that opens the panel
    mid-song starts from the next batch. The values are the ones the TV
    plotted (already octave-folded onto the guide), so a phone joining late
    doesn't re-converge an octave of its own. A `generation` counter carries
    the TV's seek-time clear.
    The renderer only pays for the stream while someone is on the other end:
    `publishPitchTrace` answers with whether anyone is subscribed (main counts
    them in `countedSubscription`) and `PitchTracePublisher` drops to a 2s probe
    when the answer is no.
- **Avatar portraits** (`scripts/getPortraits.mjs`, `main/portraits.ts`,
  `remocon/components/PmdPortraitPicker`): the avatar picker runs off a
  **local mirror** of PMDCollab SpriteCollab (no external requests at
  runtime). The build sparse-clones just `portrait/` + `tracker.json` and
  packs ~48k 40×40 PNGs into a single `extraResources/portraits/portraits.pack`
  (~78MB, content-deduped) plus a `portraits.json` manifest of
  monster/form/emotion names and byte offsets; delete those files to force a
  refresh. The main process serves `/portraits/index.json` and
  `/portraits/<form path>/<emotion>.png` on :8080; the remocon fetches the
  manifest once and searches it client-side. Picked URLs are stored
  **host-relative** (`/portraits/...`), and the remocon resolves them against its
  own origin, the renderer via `resolveProfilePictureUrl`
  (`src/common/profilePicture.ts`); pre-mirror avatars remain absolute
  raw.githubusercontent.com URLs and still work.

## Service failures (yt-dlp, DAM, JOYSOUND)

When a YouTube MV won't download, or DAM/JOYSOUND 403s from a blocked exit
IP, use the **`karaoke-service-troubleshooting`** skill. It has the yt-dlp
staleness/429 playbook and the two independent DAM network gates (geo on the
auth hosts, anonymizer reputation on the CDN) with the `403`/992-byte
fingerprint and how to pick a proxy exit that clears both.

Two things to know without opening it: yt-dlp and ffmpeg are downloaded by
`scripts/getExternalResources.mjs` into `extraResources/` (gitignored) at
build time, and the **search path (youtubei.js) and the download path (yt-dlp)
are independent**, so search can work perfectly while downloads are bot-walled.

## Verifying changes

No live-demo expectation from the user unless asked, but verify server/logic
changes yourself: curl the :8080 GraphQL API (POST-only; UTF-8 bodies via
`--data-binary @file` so Japanese keywords survive), replay pipeline logic
with offline scratch scripts (envelope/pitch analysis, the WebGL shader
harness), and check the temp-dir logs and composited outputs directly with
ffmpeg. For remocon UI, drive the real app through the TCP-proxy preview
entry. Reading app-owned credentials from the platform config path
(`%APPDATA%\karafriends\config.yaml` on Windows,
`~/Library/Application Support/karafriends/config.yaml` on macOS,
`~/.config/karafriends/config.yaml` on Linux; see `docs/configuration.md`) to
call the same APIs the app calls (for the user's own accounts) is acceptable
for testing, but never print or commit them.

## More docs

The `docs/` folder has longer-form writeups and investigation logs.
