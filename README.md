# karafriends

<img src="https://raw.githubusercontent.com/emmaworley/karafriends/master/icon.png" width="128" />

## Cloning

Do a shallow clone.

## Building

Dependencies

- Node.js 22.12 or newer, with Yarn through Corepack
- Rust
- A C/C++ toolchain, and on Linux the ALSA headers (`libasound2-dev`)

[docs/development.md](docs/development.md) has the details for each platform.

## Running

```sh
yarn install && yarn run-dev
```

DAM and JOYSOUND need an account, which goes into `config.yaml`. See
[docs/configuration.md](docs/configuration.md) for where that file is, and
[docs/overview.md](docs/overview.md) for how a session works.

To host from a Steam Deck or another SteamOS device, see
[docs/steamos.md](docs/steamos.md).
