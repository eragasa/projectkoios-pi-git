# Project Koios Pi Git

This repository owns a bounded, generic TypeScript Git integration and Pi
extension derived from `@parke.dev/pi-git`. It does not own Project Koios task,
workflow, product, or repository-coordination policy.

## Start

1. Read `UPSTREAM.md` when present.
2. Inspect the repository status and configured remotes.
3. Keep upstream provenance and the MIT license intact.
4. Use Pi SDK 1.8.0 for development and compatibility validation until the
   repository explicitly records a reviewed upgrade.

## Working rules

- Keep Git evidence neutral and typed.
- Prefer Git's machine-readable plumbing and porcelain formats with NUL-safe
  parsing where paths are returned.
- Execute Git with argv arrays, deterministic locale, prompts disabled, explicit
  timeouts, cancellation, and bounded output.
- Keep read-only library operations separate from Pi tool registration and UI.
- Preserve unrelated working-tree changes.
- Validate source changes with type checking, tests, package-loading checks, and
  dependency audit as applicable.
- Normal authorized changes include implementation, validation, commit, and a
  fast-forward push to the tracked branch unless the operator says otherwise.

## Boundaries

- Do not add Git mutation tools.
- Do not add Project Koios task meaning, workflow state, session state, or
  product policy.
- Do not create a daemon, database, credential store, transcript store, or
  persistent runtime service.
- Do not execute repository hooks, configured verification commands, or
  untrusted repository code as part of read-only Git inspection.
- Publishing packages, creating releases, changing repository visibility,
  force-pushing, or rewriting history requires separate operator direction.
