export interface SegmentDescription {
	id: string;
	label: string;
	description: string;
	searchable: boolean;
	fields: string[];
}

export interface GitDescription {
	kind: "git";
	summary: string;
	needsCredential: false;
	segments: SegmentDescription[];
	actions: { id: string; description: string; params: Record<string, string> }[];
	refuses: { id: string; reason: string }[];
}

export const GIT_DESCRIPTION: GitDescription = {
	kind: "git",
	summary:
		"Bounded local Git reads: parsed status, diffs, branches, linked worktrees, commits, and neutral file inventory. " +
		"Needs no credential and makes no network call.",
	needsCredential: false,
	segments: [
		{
			id: "changes",
			label: "Changes",
			description:
				"Working-tree status: branch, upstream position, and every changed file with a word-valued state.",
			searchable: false,
			fields: ["isRepo", "branch", "detached", "ahead", "behind", "upstream", "files", "conflicted", "conflictPaths"],
		},
		{
			id: "diff",
			label: "Diff",
			description:
				"A parsed diff for the working tree, index, one path, or a revision range. External diff commands and text conversion are disabled.",
			searchable: false,
			fields: ["files", "additions", "deletions", "truncated"],
		},
		{
			id: "branches",
			label: "Branches",
			description: "Local branches with upstream evidence, commit subjects, and optional NUL-safe linked-worktree rows.",
			searchable: false,
			fields: ["name", "current", "upstream", "ahead", "behind", "subject", "at", "worktrees"],
		},
		{
			id: "log",
			label: "Log",
			description: "Commit SHA and subject rows for a revision or range, newest first.",
			searchable: false,
			fields: ["sha", "subject"],
		},
		{
			id: "inventory",
			label: "File inventory",
			description:
				"Files under a required repository-root-relative literal pathspec, with neutral index-tracked, untracked, and HEAD membership booleans.",
			searchable: false,
			fields: ["prefix", "pathspec", "headExists", "path", "tracked", "untracked", "inHead"],
		},
	],
	actions: [],
	refuses: [
		{ id: "commit", reason: "Writing history is an operator action and is outside this read-only integration." },
		{ id: "push", reason: "Publishing to a remote is outside this local read-only integration." },
		{ id: "checkout", reason: "Changing the active working tree is outside this read-only integration." },
		{ id: "reset", reason: "Discarding repository state is outside this read-only integration." },
		{ id: "rebase", reason: "Rewriting history is outside this read-only integration." },
		{ id: "clean", reason: "Deleting untracked files is outside this read-only integration." },
		{ id: "run", reason: "Repository verification commands and arbitrary configured commands are not executed." },
	],
};
