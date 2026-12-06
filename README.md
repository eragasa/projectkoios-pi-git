# @projectkoios/pi-git

A standalone, read-only Git library and [Pi coding agent](https://pi.dev) extension derived from Luke Parke's `@parke.dev/pi-git`. See [`UPSTREAM.md`](UPSTREAM.md) for exact provenance and divergence.

The package is intentionally `private`: npm publication is not authorized. It targets Pi SDK **1.8.0** for development and compatibility validation.

## Capabilities

| Tool | Purpose |
| --- | --- |
| `git_status` | Parsed branch, upstream, conflict, staged, unstaged, and untracked state |
| `git_diff` | Parsed working-tree, staged, file, or revision-range patch |
| `git_branches` | Local branches and optional linked worktrees |
| `git_log` | Commit subjects for a revision or range |
| `git_inventory` | Neutral index-tracked, untracked, and `HEAD` file membership below a required literal pathspec |

The exported library also exposes the parsers, typed data, repository reads, bounded executor, and native renderers.

## Safety and bounds

- Git is spawned directly with argv arrays; no shell is used.
- Reads have explicit timeouts, `AbortSignal` cancellation, and bounded stdout/stderr.
- Locale is fixed to `C`; terminal and credential prompts and pagers are disabled.
- Inherited `GIT_*` control variables and global/system Git configuration are ignored, so the requested `cwd` determines repository discovery; repository-local configuration remains visible, with hooks and filesystem-monitor commands disabled for library reads.
- Diff reads disable external diff drivers and text conversion.
- Paths returned by status, worktree, and inventory operations use NUL-delimited Git formats where Git provides them.
- No tool commits, pushes, checks out, resets, rebases, cleans, runs configured verification commands, or otherwise intentionally mutates a repository.

`git_inventory` requires a repository-root-relative `prefix`. It is converted to Git's `:(top,literal)` pathspec form, so wildcard and option-like characters are treated as path text rather than Git options or glob syntax. Standard ignored files are not included in the untracked set.

## Development

```sh
npm ci
npm run typecheck
npm test
npm audit
```

Pi package loading can be checked with the Pi 1.8.0 CLI using the local package path, for example:

```sh
pi --no-extensions --no-skills --no-prompt-templates --no-themes \
  --no-mcp --offline -e . --list-models
```

## License

MIT. Copyright (c) 2026 Luke Parke. See [`LICENSE`](LICENSE).
