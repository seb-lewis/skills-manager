# Release notes

## v0.2.0

### Highlights

- **Windows support (`win-x64` zip) alongside macOS (`mac-arm64` zip):**
  - Uses NTFS directory junctions on Windows for managed skill destination links (no Administrator privileges or Developer Mode required) with normalized link target comparisons and safe junction removal.
  - Cross-platform home/path resolution (`HOME` / `USERPROFILE`), case-insensitive Windows path comparisons, Windows reserved filename protection (`CON`, `NUL`, `COM1`, trailing dots/spaces), cross-platform Git import discovery and process termination, and native dark Windows window controls (`titleBarOverlay`, hidden menu bar, `Ctrl K`, `Show in Explorer`).
- **Customizable destinations (Settings & headless CLI):**
  - Add arbitrary named local skill roots via folder picker or path, edit labels and paths on both built-in and custom destinations (with `Reset` for customized built-ins), and safely remove custom destinations—persisted locally in `~/.skills-manager/destinations.json` and reflected immediately everywhere (defaults, sidebar, Setup, Import, toggles, Edit locations, Undo/Restore, and headless CLI) with no restart.
  - Changing a destination's path safely moves only verified owned links while protecting unrelated files, unmanaged skills, and foreign symlinks, and rejects occupied targets, active disabled links, or overlapping/unsafe paths (roots, store, sync folder, home/ancestors, system dirs, files, or individual skill folders) before modifying disk state.
  - Adding a destination never accidentally adopts pre-existing skill folders; stable cross-machine IDs are derived from destination names without syncing absolute paths or creating unapproved folders; unmapped cross-machine assignments are retained without erasure and activate automatically once mapped locally.
- **Antigravity destination (`antigravity`):**
  - Added first-class support for `~/.gemini/config/skills` on both macOS and Windows, preserving compatibility with existing 20-char hex skill IDs.
- **Bidirectional multi-device sync via a private shared directory:**
  - Configured via `~/.skills-manager/sync.json` or **Settings → Sync** (bring your own Syncthing or SSH/rsync directory transport).
  - Syncthing-safe per-device layout (`devices/<deviceId>/state.json` + immutable content-addressed `devices/<deviceId>/skills/<key>/<hash>/` snapshots) with vector clocks (`contentClock` + `metaClock`)—no shared mutable index file.
  - Syncs portable skill files, `enabled` state, and `destinations` (including 3-way destination merging).
  - Preserves local `sources` paths and local POSIX permissions (including executable script bits across macOS ↔ Windows round-trips).
  - Handles new skills, edited skills, concurrent content conflicts (preserving local untouched and saving remote disabled without repeat conflict spam), edit-vs-delete conflicts, clean deletions (respecting local supporting links), incomplete Syncthing transfers, and occupied local destinations without silently overwriting unrelated files.
- **Keyboard-first collection UI & fast actions:**
  - Auto-focused ranked search (`⌘K`/`Ctrl+K`, `⌘F`/`Ctrl+F`, `/`) with `Enter` to inspect and `⌘Enter`/`Ctrl+Enter` to toggle the top match, plus `⌘I`/`Ctrl+I` to import and `Esc` to step back through selection, search, and filters.
  - Row keyboard navigation (`↑`/`↓`, `Space` to toggle with non-blocking per-row busy state and focus retention, `Shift+Space`/`Shift+Click`/`⌘A`/`Ctrl+A` for selection), inline bulk action bar in the list header, one-click row destination editing, inline row fixes (**Keep current files**, **Repair**, **Remove active links**), sidebar **Sync now** / **Sync issues** button when configured, and responsive detail drawer.
- **Automatic background sync + headless CLI:**
  - Single-instance `--background` launch flag to start the sync scheduler hidden at OS login (hiding the macOS Dock icon until opened, and exiting cleanly if automatic sync is disabled).
  - Closing the last window keeps the sync scheduler running while automatic sync is enabled; launching normally reopens and focuses the window; explicit Quit or disabling sync exits cleanly.
  - All scheduled syncs serialize with UI/IPC operations and coordinate across processes with `~/.skills-manager/sync.lock`.
  - Packaged Electron headless flags: `--list-destinations`, `--add-destination`, `--update-destination`, `--remove-destination`, `--reset-destination`, `--dest-name`, `--dest-path`, `--dest-id`, `--configure-sync`, `--setup-existing` (with `--dry-run`, skipping conflicts/external/unsafe skills safely), `--sync-once`, `--sync-dir`, `--interval`, `--device-id`, `--destinations`, `--home`, and `--json`.

### Verification

- TypeScript strict typecheck (`npm run typecheck`), production bundle (`npm run build`), full behavior E2E test suite (`npm test`, 42 tests) covering core management, recovery, customizable destinations (path/overlap validation, safe owned-link migration, unrelated-file protection, accidental-adoption prevention, two different OS-style homes sync + unmapped retention/activation, restore, headless CLI), Windows path/junction semantics, multi-home bidirectional sync, conflict handling, safety guards, serialization, and headless setup/sync.
- Real Electron + Playwright UI verification against isolated demo homes (`artifacts/ui/verify-destinations.mjs` and `artifacts/ui/verify.mjs`) confirming zero overflow and live reflection across Settings, sidebar, Edit locations, and disk links.
- Packaged macOS `arm64` zip and Windows `x64` zip builds verified with `npm_config_ignore_scripts=true`, plus live packaged-binary headless `--configure-sync`, `--setup-existing`, and `--sync-once` verification against isolated temporary homes.

### Known limits

- macOS and Windows binaries are unsigned (no Apple Developer ID / notarization or Windows Authenticode certificate).
- No automatic updater; replace the app bundle or extracted folder to update.
- Internal file symlinks inside a skill folder require Windows Developer Mode if synced onto Windows; managed destination links themselves use directory junctions and require no special privileges.
- Sync relies on an external folder transport (such as Syncthing or SSH/rsync) to replicate the configured private shared directory between machines.

---

## v0.1.0 preview

The first public build targets macOS on Apple Silicon. The app is ad-hoc signed, without a Developer ID certificate or Apple notarization.

### Verification

The release passed all 30 behavior checks. It is compiled with TypeScript and electron-vite, then packaged with electron-builder. File-operation checks use temporary homes, real folders, and file-system links. They cover setup, duplicates, conflict handling, bulk failures, retained files, imports, destination changes, Undo, and process-stop recovery.

The screenshots use demo skills in an isolated home. They show the actual packaged app. Installed personal skills are not part of the public repository or screenshots.

The ZIP includes the app only. `SHA256SUMS.txt` records its checksum.
