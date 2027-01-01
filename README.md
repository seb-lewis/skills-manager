# Skills Manager

Manage and sync your AI coding skills across macOS and Windows — [macOS (Apple Silicon)](https://github.com/seb-lewis/skills-manager/releases) · [Windows (x64)](https://github.com/seb-lewis/skills-manager/releases)

![Your skills in one searchable collection](docs/screenshots/collection.png)

## What you can do

- **Keep one shared copy.** Skills are folders of instructions and supporting files used by coding tools such as **Claude Code, Codex, Antigravity, Pi, OpenCode**, and any custom local destination. Edit a skill once and every linked tool sees the change.
- **Find what is installed.** See skills across your coding tools in one searchable, keyboard-first list (`⌘K`/`Ctrl+K` or `/` to search, `↑`/`↓` to move, `Space` to toggle, `Enter` to inspect, `⌘Enter`/`Ctrl+Enter` to toggle the top search result, `⌘I`/`Ctrl+I` to import).
- **Bring your skills with you.** Import existing skill folders or add skills from GitHub and skills.sh.
- **Control your collection.** Enable, disable, edit destinations, repair links, or delete skills individually or in bulk (`Shift+Space` / `Shift+Click` / `⌘A`/`Ctrl+A`). Disabling keeps the skill's files.
- **Keep your current setup.** Skills stay linked in the folders where they were found—using symlinks on macOS and directory junctions on Windows (no Administrator privileges required).
- **Sync across machines.** Configure a private shared directory in `~/.skills-manager/sync.json` (or **Settings → Sync**) for automatic background bidirectional sync (including `--background` at OS login), plus headless `--sync-once` for scripts and servers.
- **Leave when you want.** Undo setup to put normal skill folders back before removing the app.

## Install

### macOS (Apple Silicon)

1. Download the macOS `arm64` zip from the [releases page](https://github.com/seb-lewis/skills-manager/releases) and unzip it.
2. Move **Skills Manager.app** to **Applications**.
3. Open the app.

This release is not signed with an Apple Developer ID or notarized, so macOS may block it. If you choose to open it, follow [Apple's instructions](https://support.apple.com/en-us/102445).

### Windows (x64)

1. Download the Windows `x64` zip from the [releases page](https://github.com/seb-lewis/skills-manager/releases) and extract it.
2. Run **Skills Manager.exe**.

Windows builds use NTFS directory junctions for destination links so Skills Manager works without Administrator privileges or Developer Mode.

## Supported destinations

Built-in destinations are preconfigured below, and you can edit any destination's label or folder (including built-ins) or add and remove custom destinations in **Settings → Harnesses** (saved locally in `~/.skills-manager/destinations.json`, taking effect immediately without restarting).

| Destination ID | Tool | Default path |
| --- | --- | --- |
| `agents` | Shared Agents (Codex, OpenCode) | `~/.agents/skills` |
| `claude` | Claude Code (and OpenCode) | `~/.claude/skills` |
| `antigravity` | Antigravity | `~/.gemini/config/skills` |
| `pi` | Pi | `~/.pi/agent/skills` |
| `opencode` | OpenCode | `~/.config/opencode/skills` (or `$XDG_CONFIG_HOME/opencode/skills`) |
| `codex` | Codex | `~/.codex/skills` (or `$CODEX_HOME/skills`) |

- **Safe path changes & removal:** Changing a destination's path safely moves only managed links owned by Skills Manager and rejects overlapping or occupied targets before changing disk state. Removing a custom destination removes only owned links and never deletes unrelated files.
- **Harness logos & icon picker:** Skills Manager bundles offline brand marks for 20 popular coding harnesses (**Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Pi, Cursor, GitHub Copilot, Windsurf, Cline, Roo Code, Kilo Code, Amp, Goose, Kiro, Trae, Junie, OpenHands, Devin, and Qwen Code**) while keeping a generic icon for **Shared Agents**. Names, aliases, destination IDs, and common folders match automatically, and **Settings → Harnesses** includes an icon picker (with all 20 harness logos, neutral glyphs, and an **Automatic** reset) to customize any destination locally without changing its sync ID or links.
- **Cross-machine portability:** Custom destinations use stable IDs derived from their name (for example, `Cursor` → `cursor`). Absolute local paths and icon overrides stay in `~/.skills-manager/destinations.json` and are never synced. Skills assigned to a destination that is not yet configured on another machine retain that assignment without creating unapproved folders and activate automatically once you map that destination locally.

![Customize destinations and pick harness icons in Settings](docs/screenshots/destinations-picker.png)

## Fast keyboard & collection workflows

- **Search & rank:** Search focuses automatically on launch (`⌘K` / `Ctrl+K`, `⌘F` / `Ctrl+F`, or `/`) and ranks exact and prefix name matches ahead of description and source matches.
- **Quick toggle & inspect:** From search, press `Enter` to open the top match, `⌘Enter` / `Ctrl+Enter` to toggle it immediately, or `↓` / `↑` to move into the list. In the list, press `Space` to toggle the focused skill (non-blocking per row), `Enter` to inspect details, or click **Sync to** in a row to edit its devices and harnesses.
- **Filters & bulk actions:** Filter by view (**All skills**, **Exceptions**, and **Needs review** when issues exist) or by device in the sidebar. Select rows with `Shift+Space`, `Shift+Click`, or `⌘A` / `Ctrl+A` to reveal inline bulk actions (**Keep current files**, **Enable**, **Disable**, **Delete**). Press `Esc` to unwind selection, search, and filters.
- **Inline fixes & sync:** Rows needing attention show one-click inline actions (**Keep current files**, **Repair**, **Remove active links**). Once a shared sync folder is configured, the sidebar shows a one-click **Sync now** (or **Sync issues**) action. Press `⌘I` / `Ctrl+I` to open **Import**.

## Start with the skills you already have

Choose **Review existing skills** (or run `--setup-existing` headlessly). The app finds existing skills, groups identical copies, and lets you resolve name conflicts before applying setup.

Setup copies each skill to `~/.skills-manager/skills/` and verifies the copy. It then replaces the original folder with a link to the stored copy so your coding tools keep finding the skill at the same location.

![Review existing skills before setup](docs/screenshots/setup.png)

## Push skills to SSH devices

In **Settings → Devices → Connect device**, enter an SSH config alias or host, optional user and port, and choose the harness folders on that machine. Use a trusted host with non-interactive SSH authentication and Python 3. The remote machine needs no Skills Manager installation.

New imports default to every device and harness. Open **Devices** to restrict a skill to a fixed list, or **Harnesses** to exclude a harness across those devices. All includes future devices and harnesses. **Exceptions** shows restricted assignments. Each harness controls its own folder. Tools that also scan shared folders can still discover a skill there.

The desktop app pushes enabled skills on connection, after changes, and periodically while running, including in background mode. Accept changed files with **Keep current files** before publishing them. Check **Settings → Devices** for errors and retry. Removing a device needs a connection to unlink managed entries. Device addresses and assignments stay on the controller.

## Skill reads

Click **Reads** to sort by recorded use. Open a skill to see the last read, number of distinct days, and counts by agent. A zero means no recorded reads. Bulk audits count too.

While running, Skills Manager checks local Codex sessions (including compressed archives), Claude Code projects, Pi sessions, OpenCode tool records, and Antigravity CLI and T3 read events every minute. It matches managed paths and named skill activations, including disabled skills with history. It counts each skill once per recorded tool call and skips recognized failures. Unlogged reads, unsupported shell expressions, deleted history before the first scan, and activity on other devices may be missing.

The background index in `~/.skills-manager/reads.sqlite` keeps skill IDs, agent names, timestamps, hashed event identifiers and scan checkpoints. It stores no chat text or command output. Counts stay local.

## Audit skills

Choose **Settings → Copy audit prompt** and paste it into an agent with local file access. The prompt references the managed skills directory, catalog and device configuration. It asks for a read-only conflict report with file and line references.

## Bidirectional shared-folder sync

Skills Manager syncs through a **private shared directory** that you connect across machines separately (for example with **Syncthing** or **SSH/rsync**).

- Each device writes only inside its own `devices/<deviceId>/` folder inside the shared directory, with immutable content-addressed snapshots and vector clocks—avoiding Syncthing mutable-index conflicts.
- Syncs portable skill files, `enabled` state, and `destinations`.
- Preserves local `sources` paths and local POSIX permissions (including executable script bits across macOS ↔ Windows round-trips).
- Never overwrites unrelated files in the shared folder or in destination folders.
- Preserves both sides on concurrent content conflicts (keeping your local skill untouched and saving the remote copy disabled as `<name>-conflict-<hash>`).

### Config file (`~/.skills-manager/sync.json`)

```json
{
  "enabled": true,
  "directory": "/Users/you/Sync/skills-manager",
  "intervalSeconds": 60,
  "deviceId": "macbook"
}
```

- `enabled`: enables automatic scheduled sync while the app is running (including in the background after closing the window).
- `directory`: absolute path (or `~/...`) to your private Syncthing/SSH-synced folder.
- `intervalSeconds`: automatic sync interval in seconds (default `60`, minimum `10`, `0` disables background polling).
- `deviceId`: optional stable identifier for this machine (generated automatically if omitted).

### Background login launch (`--background`)

Start the single-instance app hidden at OS login so automatic sync runs without popping open a window:

**macOS:**
```sh
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --background
```

**Windows (PowerShell / Startup shortcut):**
```powershell
& ".\Skills Manager.exe" --background
```

- When launched with `--background` and automatic sync is enabled (`enabled: true`, `directory` set, `intervalSeconds > 0`), the scheduler starts hidden (with the macOS Dock icon hidden until you open the window). If automatic sync is disabled, `--background` exits cleanly instead of idling.
- Closing the last window keeps the single-instance sync scheduler running while automatic sync is enabled; launching **Skills Manager** normally reopens and focuses the window (even when no window is open).
- Explicitly quitting the app (e.g. `⌘Q` on macOS) or disabling automatic sync stops the scheduler and exits cleanly when no window is open.

### Headless CLI (packaged app)

Run the packaged binary headlessly without opening a window:

**macOS:**
```sh
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --add-destination --dest-name "Cursor" --dest-path "$HOME/.cursor/skills"
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --list-destinations
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --configure-sync --sync-dir "$HOME/Sync/skills-manager" --interval 60
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --setup-existing --dry-run
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --setup-existing --sync-once
"/Applications/Skills Manager.app/Contents/MacOS/Skills Manager" --sync-once
```

**Windows (PowerShell):**
```powershell
& ".\Skills Manager.exe" --add-destination --dest-name "Cursor" --dest-path "C:\Users\$env:USERNAME\.cursor\skills"
& ".\Skills Manager.exe" --list-destinations
& ".\Skills Manager.exe" --configure-sync --sync-dir "C:\Users\$env:USERNAME\Sync\skills-manager" --interval 60
& ".\Skills Manager.exe" --setup-existing --dry-run
& ".\Skills Manager.exe" --setup-existing --sync-once
& ".\Skills Manager.exe" --sync-once
```

- `--list-destinations`, `--add-destination`, `--update-destination <id>`, `--remove-destination <id>`, and `--reset-destination <id>` (with `--dest-name`, `--dest-path`, optional `--dest-id`, and optional `--dest-icon <id|auto>`) manage `~/.skills-manager/destinations.json` with the same link-preservation and safety checks as the GUI.
- `--setup-existing` adopts only clean, non-conflicting existing personal skills in place and leaves name conflicts, external skills, and issue-bearing folders untouched.
- `--sync-once` runs one serialized bidirectional sync cycle (coordinated via `~/.skills-manager/sync.lock` so it is safe even while the GUI app is open) and exits `0` on clean completion or `1` if issues occurred.
- Add `--json` for machine-readable output or `--home <path>` to target a specific home directory.

## Add new skills

Choose **Import**, then select a local folder or paste a GitHub repository, skills.sh link, or supported `skills add` command. Select the skills you want and import them. Expand Devices or Harnesses to set exceptions.

![Choose skills and locations before importing](docs/screenshots/import.png)

## Undo setup or remove the app

Open **Settings → Undo setup** to review the locations that will be restored, then choose **Restore skills**. Undo also saves the full collection in a `Skills Manager Export-…` folder in your home folder.

## More information

- [Release notes and known limits](docs/RELEASE.md)
- [Build from source](docs/DEVELOPMENT.md)
- [Report a problem](https://github.com/seb-lewis/skills-manager/issues)
- [MIT license](LICENSE) · [Third-party notices](docs/THIRD_PARTY_NOTICES.md)
