# projects-panel

Local GUI plugin for OpenCode Desktop that adds the **Settings > Project maintenance** page, to maintain the server's project database.

## What it does

- Lists every project, archived ones included (toggle), grouped into collapsible sections.
- Shows the name or last path segment, the full path, session count, accumulated cost, last activity, and the `duplicate`, `catch-all`, `archived` and `stopped` badges (more than 60 days without a session).
- Creates and renames groups and assigns each project to one. Groups live in the plugin's global Store, not in the database.
- Renames the project, copies its id, picks the icon color from a fixed palette, and edits its path with prior verification.
- Archives and unarchives projects from the panel, individually or in bulk, with confirmation. The write touches only `time_archived` and `time_updated` in the database.
- Merges duplicate projects in the background through a serial queue. The merge moves sessions and references to the target and deletes the source row, with an automatic logical backup before writing.
- Lists past merges and undoes only what that merge moved, using the journal saved beside the backup.
- Shows a visible merge queue with status (Queued, Running, Done, Failed, Cancelled), readable errors, and a Cancel action for queued jobs.

Path editing resolves the project id the same way the server does: the `opencode` file in the git common directory, the normalized origin remote (`git-remote:<host>/<path>`), or the root commit. A missing path or a diverging id blocks saving. Without git or without a root commit, saving asks for explicit confirmation.

The package has two halves. The GUI half is a Psychoscript plugin described by `plugin.toml` (`entry = "gui/init.js"`, plain CommonJS in `gui/`, no build step). The server half is `index.ts` at the root, loaded by the CLI; it registers the `projects-panel` RPC methods `setArchived`, `setArchivedMany`, `mergePreview`, `enqueueMerge`, `listMergeJobs`, `cancelMergeJob`, `listMerges` and `undoMerge`.

It only writes to the database for the archiving and merging described above, always from an explicit user action, and a merge always writes a logical backup first.

## Logical backup and merge queue

- The merge backup is a compact logical JSON snapshot (`merge-*.backup.json`) containing the full source project row and the full rows of affected tables with `project_id = source` (`session`, `session_v2`, `permission`, `automation`, `project_directory`, `worktree`, and conditionally `artifact` and `env_secret` when those tables exist). It never copies `env_secret.value`.
- The journal (`merge-*.json`, v2) stores merge status (`prepared`/`committed`) and backup metadata (file, bytes, sha256). Legacy v1 journals remain readable, listable and undoable.
- Write order: backup, journal prepared, SQLite transaction, journal committed, retention. A failure before commit cleans partial backup/journal files. A prepared journal is reconciled on load: source exists means not committed; source missing with a committed journal means committed.
- Retention keeps merge backups by count and total bytes (20 entries or 50 MB, whichever comes first), removes the oldest safely, and cleans old `.tmp` and orphan backup files. Legacy `.db` backups are not deleted automatically by the plugin.
- Merge jobs are serial, in memory, and persisted atomically to `jobs.json` (chmod 600) in the backup directory. States: queued, running, done, failed, cancelled. Queued jobs are resumed after restart; a running job interrupted by restart is reconciled (source still exists -> failed, source missing and committed journal -> done). Only queued jobs can be cancelled. The same active source/target pair is deduped; a different target for an active source is rejected.

## Legacy backup cleanup

Legacy full-database `.db` backups (from the old VACUUM INTO flow) and orphan journal files can be listed and removed explicitly with:

```bash
bash scripts/cleanup-legacy-backups.sh
bash scripts/cleanup-legacy-backups.sh "$HOME/.local/share/opencode/backups/projects-panel" --yes
```

The script is dry-run by default and only removes files when `--yes` is passed explicitly.

## Screenshots

| Project list | Session expansion |
| --- | --- |
| ![Project list](docs/shots/project-list.png) | ![Session expansion](docs/shots/session-expansion.png) |

## Requirements

OpenCode Desktop 2.6 or newer (Psychoscript GUI contract 1.22). Bun for the server-side typecheck and tests.

## Configuration

Add this line to the `plugins` array of `~/.config/opencode/opencode.jsonc`, pointing at the plugin folder:

```jsonc
"/path/to/opencode/plugins/projects-panel",
```

The plugin id, used in command and store ids, is `projects-panel`.

## Development

- `bun run typecheck` checks the server half.
- `bun test` runs the backup/queue tests against synthetic temporary databases.
- The GUI half is read straight from `plugin.toml`; to try it without installing, run `opencode-desktop --plugin-dir <folder>`.
- Saving a file reloads the plugin in place in a development build, or with `--plugin-hot`.
- After editing the plugin files, OpenCode Desktop asks for approval again (it remembers the files' SHA-256).
- The legacy Electron implementation is kept under `src/` for reference only.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): what to ask for and the expected template for each kind of contribution (bug, feature, code, documentation and interface).

## License

MIT, in [LICENSE](LICENSE).
