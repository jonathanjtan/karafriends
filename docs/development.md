# Development

This page walks through getting karafriends to build from a clean
checkout. The supported platforms are macOS (arm64 and x86_64), Linux
x86_64 and Windows x86_64; the project has historically been developed
primarily on macOS.

## Prerequisites

You need:

- **Yarn** (the package manager). Karafriends pins itself to Yarn 4.x via
  the `packageManager` field in `package.json`, so Corepack will pick the
  right version automatically. Node 22.12 or newer is needed. Node 25 and
  later come without Corepack: run `npm install -g corepack` first. Then
  `corepack enable` adds the `yarn` command.
- **Rust** (the systems programming language) plus Cargo, its build tool.
  Install via [rustup](https://rustup.rs/). A stable toolchain is enough
  for builds; the test target uses nightly with `cargo-careful`.
- A working **C/C++ toolchain** for the system you're on:
  - Windows: Visual Studio Build Tools with the "Desktop development with
    C++" workload.
  - macOS: Xcode command-line tools (`xcode-select --install`).
  - Linux: `build-essential` or your distro's equivalent, plus
    `libasound2-dev` (or `alsa-lib-devel` on RPM-based distros) for the
    audio backend.
- **git** and an **internet connection** during the first build, because
  the build downloads `yt-dlp`, `ffmpeg` and the avatar portraits (and on
  Windows, Steinberg's ASIO SDK).

You do _not_ need anything from Anthropic, OpenAI, DAM, or JOYSOUND to
get the app _building_. Credentials only matter at runtime when you
actually queue a DAM/JOYSOUND song.

## Cloning

The repo has a large history. The README recommends a shallow clone:

```sh
git clone --depth 1 https://github.com/emmaworley/karafriends.git
cd karafriends
```

A shallow clone gets you the latest snapshot only; if you later need
full history (e.g., to write commits with `git blame`-aware tooling) you
can deepen with `git fetch --unshallow`.

## First run

```sh
yarn install
yarn run-dev
```

`yarn install` does two things: installs Node packages using Yarn's
"Plug'n'Play" mode (no `node_modules` folder, since Yarn keeps everything
zipped under `.yarn/cache/`), downloads the Electron binary, and registers
Husky's Git hooks for linting on commit.

`yarn run-dev` does a lot more:

1. **`get-external-resources`** downloads `yt-dlp`, `ffmpeg`, the avatar
   portraits and, on Windows, the ASIO SDK, into `extraResources/` and
   `buildResources/`. Files already there are kept, except `yt-dlp`, which
   is refreshed on every build.
2. **`build-native-dev`** compiles the Rust audio module via Cargo
   and copies the resulting `.node` file to `native/index.node`.
3. **`build-relay-dev`** runs the Relay compiler. It scans the
   TypeScript sources for `graphql` tagged template literals, type-checks
   each against [src/common/schema.graphql](../src/common/schema.graphql),
   and generates the `__generated__/*.ts` files Relay needs at runtime.
4. **`build-parcel-dev`** bundles the four targets (main, preload,
   renderer, remocon) into `build/dev/`.
5. **`parcel watch`** keeps the renderer and remocon bundles up to date,
   and [scripts/devStaticServer.mjs](../scripts/devStaticServer.mjs) serves
   them on port 3000. The main Express server reverse proxies non-GraphQL
   requests to it in development.
6. **`node electron.js build/dev/main_/index.js`** launches Electron, which
   runs the built main bundle, opens the renderer window, and starts the
   Express server on port 8080.

After that, edit a `.tsx` or `.css` file in the renderer or remocon and
reload the page; there is no hot reload. Changes to the Rust module, the
preload script or the main process need a restart of `yarn run-dev`.

## What if it doesn't build?

A few common stumbling blocks:

- **`getExternalResources` fails on Windows** because Steinberg's ASIO
  SDK download URL occasionally redirects in a way 7zip doesn't like.
  If you don't need ASIO (the WASAPI fallback works fine for most
  cases), you can skip the download. See section 10 of
  [windows-dev-setup.md](windows-dev-setup.md).
- **`cargo build` fails on Linux** with an `alsa.h not found` error.
  Install your distro's ALSA development headers.
- **Type errors in `__generated__/*.ts`** after pulling new changes
  usually mean the Relay compiler hasn't re-run. Try
  `yarn build-relay-dev`.

## Useful scripts

All defined in [package.json](../package.json) under `scripts`.

| Command                       | What it does                                                           |
| ----------------------------- | ---------------------------------------------------------------------- |
| `yarn run-dev`                | Full dev pipeline + Electron, described above.                         |
| `yarn build-dev`              | Just the dev bundles, no Electron.                                     |
| `yarn build-prod`             | Production bundles (optimized, no source maps).                        |
| `yarn build-native-dev`       | Just the Rust module, debug.                                           |
| `yarn build-native-prod`      | Just the Rust module, release.                                         |
| `yarn build-relay-dev`        | Re-run Relay codegen.                                                  |
| `yarn build-parcel-dev`       | Re-run Parcel bundling.                                                |
| `yarn package-prod`           | Package what is in `build/prod` and zip it. Run `build-prod` first.    |
| `yarn test:unit`              | TypeScript unit tests (`src/**/*.test.ts`).                            |
| `yarn typecheck`              | Typecheck with `tsc`.                                                  |
| `yarn test:native`            | `cargo clippy` plus `cargo +nightly careful test` for the Rust crates. |
| `yarn test:wdio`              | End-to-end tests via WebdriverIO (see [tests/wdio/](../tests/wdio/)).  |
| `yarn get-external-resources` | Refresh `yt-dlp` and download whatever else is missing.                |

## How the four bundles fit on disk

After a `build-dev` or `build-prod`:

```
build/
  dev/  (or prod/)
    main_/          Bundle for the Electron main process
      index.js
    preload/        Preload script bundle
      index.js
    renderer/       Renderer (TV) bundle
      index.html
      ...
    remocon/        Remocon (phone) bundle
      index.html
      ...
```

`package.json`'s `main` field points at `build/prod/main_/index.js` so a
production-installed Electron picks up the right entry. In dev,
[electron.js](../electron.js) at the repo root is the entry; it spawns
Electron with the path to the dev main bundle and sets up Yarn PnP
resolution for the main process.

## Testing

There are three layers of tests:

- **Rust unit tests** in [native/karafriends-lib/src/](../native/karafriends-lib/src/),
  for the audio callbacks and pitch detection. Run with `yarn test:native`.
- **End-to-end tests** in [tests/wdio/](../tests/wdio/), driven by
  WebdriverIO. They serve `build/dev`, start Electron with a throwaway
  profile, and exercise the renderer and remocon through Chromium
  automation. Run `yarn build-dev`, then `yarn test:wdio`.
- **TypeScript unit tests** beside the code as `src/**/*.test.ts`, run on
  Node's test runner with `yarn test:unit`.

## CI

[The build workflow](../.github/workflows/build.yaml) builds and tests every
push to `master` and every pull request on GitHub's machines. The Linux job
also runs the browser tests, packages the app and lints the native code for
macOS. The Mac job builds the app for Apple Silicon, but on an Intel Mac, because
GitHub's Apple Silicon machines are nearly always taken. The native tests run as
Intel code there. Run `yarn test:native` on an Apple Silicon Mac after changing
the native code.

GitHub drops a job that has waited 15 minutes for a free machine, and shows it
as cancelled. On `master`,
[another workflow](../.github/workflows/retry-build.yaml) then runs it again, up
to seven times. After that, "Re-run failed jobs" on the run's page tries again.

To build and test for Apple Silicon on your own Mac instead:

1. Register the Mac under Settings, Actions, Runners, with the label
   `karafriends-integration`.
2. In the Actions tab, open Build, choose "Run workflow" and tick the box for
   your own Mac. That run also does the browser tests there.

A pull request runs its own copy of the workflow file, so it can ask for any
registered runner, and its code then runs on that Mac. On a public repository,
set Settings, Actions, General to require approval for all outside
contributors, or remove the runner when you are not using it.

None of this is needed to build on your own machine with the commands above.

## Code style

The Husky `pre-commit` hook runs `cargo clippy`, and then on the staged files
(configured under `lint-staged` in `package.json`):

- Prettier on every file.
- TSLint with `--fix` on `.ts`/`.tsx` files.
- `rustfmt` on `.rs` files.

TSLint is end-of-life upstream but the project still uses it, and some
flag combinations look unusual compared to ESLint.

## Packaging a release

`yarn build-prod` followed by `yarn package-prod` produces a
platform-native bundle (a `.app` on macOS, a directory elsewhere) under
`dist/` and zips it. `package-prod` does not compile anything. On macOS the
bundle is code-signed and notarized only when `NOTARIZATION_KEY_PATH` is
set, with the identity hardcoded in `packager.js`; without it you get an
unsigned `.app`.

[The release workflow](../.github/workflows/release.yaml) builds and
packages each platform and attaches the zips to a GitHub Release. Started by
hand on a branch, it keeps them as artifacts on the run's page instead.

## decryptor/

Not part of the runtime app. This folder contains two standalone Python
scripts and a `requirements.txt`. They reverse the encryption DAM uses
on certain song-file formats. You don't need them to run karafriends;
they're tools for offline experimentation.
