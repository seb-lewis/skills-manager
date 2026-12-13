# Build from source

Use Node.js 22 or later on macOS or Windows. Git is needed for repository imports.

```sh
npm ci --ignore-scripts
npm test
```

## Packaging

Dependency lifecycle scripts remain disabled (`npm_config_ignore_scripts=true`). Packaging downloads the target Electron runtime; it does not require a signing certificate.

### macOS (`arm64` zip)

```sh
npm_config_ignore_scripts=true npm run package:mac
npm_config_ignore_scripts=true npm run dist:mac
```

Writes the app bundle to `release/mac-arm64/Skills Manager.app` and the distributable archive to `release/Skills Manager-0.2.0-arm64-mac.zip`.

### Windows (`x64` zip)

```sh
npm_config_ignore_scripts=true npm run package:win
npm_config_ignore_scripts=true npm run dist:win
```

Writes the unpacked build to `release/win-unpacked/` and the distributable archive to `release/Skills Manager-0.2.0-win.zip` (or arch-suffixed zip in `release/`). `signAndEditExecutable` is disabled so Windows `x64` archives can be packaged on either Windows or macOS without Wine.

## Development

To run the development server, use `npm run dev` after the Electron runtime is available in `node_modules/electron/dist`.

To test against an isolated home directory without touching your personal skills, set `SKILLS_MANAGER_HOME` (or pass `--home <path>` to headless commands).

The app uses Electron, React, TypeScript, Radix UI, and Motion. UI component provenance and license notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
