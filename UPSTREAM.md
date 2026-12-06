# Upstream provenance

- **Source:** <https://github.com/LukasParke/pi-extensions>
- **Exact commit:** `97cada156cd53c9c6b3b5b2b865c61a8e02de46c`
- **Source subdirectory:** `packages/pi-git`
- **Upstream package:** `@parke.dev/pi-git` version `0.3.0`
- **License:** MIT; Luke Parke's 2026 copyright and license text are preserved in [`LICENSE`](LICENSE).
- **Extraction method:** the exact commit was fetched into a temporary bare Git repository, inspected with `git ls-tree` and `git show` without checkout or code execution, then `git archive <commit> packages/pi-git` was extracted with the leading monorepo path removed.

## Local divergence

This repository is a standalone, private npm package named `@projectkoios/pi-git`, pinned for development and compatibility testing against Pi SDK 1.8.0. It keeps the upstream read-only Git library, extension, skill, tests, native rendering, status, diff, branch/worktree, and log capabilities, with these bounded changes:

- removed the configurable pre-PR checklist and all arbitrary command execution;
- made local Git execution abortable, timeout-bounded, output-bounded, argv-only, non-interactive, pager-free, and deterministic-locale;
- stripped inherited `GIT_*` control variables and ignored global/system Git configuration while retaining repository-local evidence;
- disabled hooks and filesystem-monitor commands for library Git reads, and disabled external diff/text-conversion commands for diff reads;
- changed linked-worktree inspection to NUL-delimited porcelain parsing;
- added a neutral file inventory covering index-tracked, untracked (excluding standard ignored files), and `HEAD` membership under a required top-level literal pathspec;
- added a `git_inventory` Pi tool and corresponding schemas, renderers, documentation, and adversarial tests;
- replaced monorepo-only renderer tests and configuration with standalone equivalents.

No Project Koios task semantics, workflow state, persistence, credentials, daemon, Git mutation tools, package publication, or release machinery are included.
