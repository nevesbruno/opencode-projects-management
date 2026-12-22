# projects-panel

Local GUI plugin for OpenCode Desktop that adds the **Settings > Project maintenance** page, to maintain the server's project database.

## What it does

- Lists every project, archived ones included (toggle), grouped into collapsible sections.
- Shows the name or last path segment, the full path, session count, accumulated cost, last activity, and the
  `duplicate`, `catch-all`, `archived` and `stopped` badges (more than 60 days without a session).
- Creates and renames groups and assigns each project to one. Groups live in the plugin's global Store, not in the database.
- Renames the project, copies its id, picks the icon color from a fixed palette, and edits its path with prior verification.
- Archives and unarchives projects from the panel, individually or in bulk, with confirmation. The write touches only
  `time_archived` and `time_updated` in the database.
- Merges duplicate projects from the panel, moving sessions and references to the target and deleting the source row,
  with an automatic database backup before writing.
- Lists past merges and undoes only what that merge moved, using the journal saved beside the backup.

Path editing resolves the project id the same way the server does: the `opencode` file in the git common directory,
the normalized origin remote (`git-remote:<host>/<path>`), or the root commit. A missing path or a diverging id blocks
saving. Without git or without a root commit, saving asks for explicit confirmation.

The package has two halves. The GUI half is a Psychoscript plugin described by `plugin.toml` (`entry = "gui/init.js"`,
plain CommonJS in `gui/`, no build step). The server half is `index.ts` at the root, loaded by the CLI; it registers the
`projects-panel` RPC methods `setArchived`, `setArchivedMany`, `mergePreview`, `merge`, `listMerges` and `undoMerge`.

It only writes to the database for the archiving and merging described above, always from an explicit user action, and
a merge always writes a backup first.

## Screenshots

| Project list | Session expansion |
| --- | --- |
| ![Project list](docs/shots/project-list.png) | ![Session expansion](docs/shots/session-expansion.png) |

## Requirements

OpenCode Desktop 2.6 or newer (Psychoscript GUI contract 1.22). Bun for the server-side typecheck.

## Configuration

Add this line to the `plugins` array of `~/.config/opencode/opencode.jsonc`, pointing at the plugin folder:

```jsonc
"/path/to/opencode/plugins/projects-panel",
```

The plugin id, used in command and store ids, is `projects-panel`.

## Development

- `bun run typecheck` checks the server half.
- The GUI half is read straight from `plugin.toml`; to try it without installing,
  run `opencode-desktop --plugin-dir <folder>`.
- Saving a file reloads the plugin in place in a development build, or with `--plugin-hot`.
- After editing the plugin files, OpenCode Desktop asks for approval again (it remembers the files' SHA-256).
- The legacy Electron implementation is kept under `src/` for reference only.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): what to ask for and the expected template for each kind of contribution (bug, feature, code, documentation and interface).

## License

MIT, in [LICENSE](LICENSE).
