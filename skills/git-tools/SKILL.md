---
name: git-tools
description: Use bounded, structured, read-only Git tools for repository status, diffs, branches, worktrees, history, and neutral file inventory. Use when inspecting local Git evidence without mutating the repository or running repository commands.
license: ../../LICENSE
compatibility: Pi 1.8.0 or newer; local Git executable required.
---

# Git tools

Prefer `git_status`, `git_diff`, `git_branches`, `git_log`, and `git_inventory` over parsing Git text in a shell.

- Start with `git_status` for working-tree evidence.
- Use `git_diff` for parsed patches; pass `ref` only for a revision or range.
- Use `git_branches` with `include_worktrees` for linked checkout evidence.
- Use `git_log` for commit subjects.
- Use `git_inventory` with an explicit repository-root-relative literal `prefix` to compare index-tracked, untracked, and `HEAD` membership.

These tools are read-only and bounded. They do not run repository verification commands. Use operator-authorized tooling for Git mutations.
