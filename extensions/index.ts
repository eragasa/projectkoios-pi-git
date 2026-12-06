import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { summarizeDiff } from "../src/diff.ts";
import { isRepository, LocalGitExec, repositoryRoot } from "../src/exec.ts";
import { branches, commitsBetween, diff, inventory, isSafeRevisionSpec, status, worktrees } from "../src/repo.ts";
import { branchesSchema, diffSchema, inventorySchema, logSchema, statusSchema } from "../src/schemas.ts";
import { renderToolCall, renderToolResult } from "../src/tui.ts";

const MAX_LIMIT = 200;
const namespace = { name: "git", description: "Bounded, read-only local Git evidence" };
const readAnnotations = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
};

function ok(text: string, details: unknown = {}) {
	return {
		content: [{ type: "text" as const, text }],
		details,
		structuredContent: JSON.parse(JSON.stringify(details)),
	};
}

function refuse(text: string, details?: unknown) {
	const data = { refused: true, ...(typeof details === "object" && details !== null ? details : {}) };
	return { ...ok(text, data), structuredContent: { ...data, error: text }, isError: true };
}

const exec = new LocalGitExec();

async function repoDir(
	pathArg: string | undefined,
	ctx: ExtensionContext,
	signal?: AbortSignal,
): Promise<{ cwd: string } | { error: string }> {
	const start = pathArg !== undefined && pathArg.trim() !== "" ? pathArg : ctx.cwd;
	if (!(await isRepository(exec, start, signal))) {
		return {
			error: `${start} is not inside a git repository. Pass path to point at one, or run this from a checkout.`,
		};
	}
	const root = await repositoryRoot(exec, start, signal);
	return { cwd: root ?? start };
}

export default function git(pi: ExtensionAPI): void {
	const registerTool: ExtensionAPI["registerTool"] = (tool) =>
		pi.registerTool({
			...tool,
			renderCall: (args, theme, context) => renderToolCall(tool.name, args, theme, context),
			renderResult: (result, options, theme, context) =>
				renderToolResult(tool.name, result, options, theme, context),
		});

	registerTool({
		name: "git_status",
		namespace,
		annotations: readAnnotations,
		outputSchema: statusSchema,
		label: "Git status",
		description:
			"Parsed working-tree status: branch, upstream position, conflicts, and every changed path with a word-valued state.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "A directory inside the repository. Defaults to the current one." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const p = params as { path?: string };
			try {
				const r = await repoDir(p.path, ctx, signal);
				if ("error" in r) return refuse(r.error);
				const st = await status(exec, r.cwd, { signal });
				const lines = [
					st.detached ? "HEAD is detached" : `on ${st.branch ?? "(unknown)"}`,
					st.upstream === null
						? "no upstream"
						: `tracking ${st.upstream}${st.ahead > 0 ? `, ahead ${String(st.ahead)}` : ""}${st.behind > 0 ? `, behind ${String(st.behind)}` : ""}`,
					st.conflicted
						? `CONFLICTS unresolved: ${st.conflictPaths.map(displayPath).join(", ")}`
						: `${String(st.files.length)} change(s)`,
				];
				for (const f of st.files.slice(0, MAX_LIMIT)) {
					lines.push(`  ${f.status}${f.staged ? "" : " (unstaged)"}: ${displayPath(f.path)}`);
				}
				if (st.files.length > MAX_LIMIT) lines.push(`  … and ${String(st.files.length - MAX_LIMIT)} more`);
				return ok(lines.join("\n"), { cwd: r.cwd, status: st });
			} catch (error) {
				return refuse(explain(error));
			}
		},
	});

	registerTool({
		name: "git_diff",
		namespace,
		annotations: readAnnotations,
		outputSchema: diffSchema,
		label: "Git diff",
		description:
			"A parsed diff for the working tree, index, one literal path, or a validated revision/range. External diff commands are disabled.",
		parameters: Type.Object({
			ref: Type.Optional(Type.String({ description: 'Omit for the working tree, use "--staged" for the index, or pass a revision/range.' })),
			file: Type.Optional(Type.String({ description: "Limit to one literal path." })),
			path: Type.Optional(Type.String({ description: "A directory inside the repository." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const p = params as { ref?: string; file?: string; path?: string };
			try {
				const r = await repoDir(p.path, ctx, signal);
				if ("error" in r) return refuse(r.error);
				const ref = p.ref?.trim();
				if (ref !== undefined && ref !== "" && ref !== "--staged" && !isSafeRevisionSpec(ref)) {
					return refuse(`"${ref}" is not a revision this tool will pass to git.`);
				}
				const target =
					ref === "--staged"
						? ({ kind: "staged" } as const)
						: ref !== undefined && ref !== ""
							? ({ kind: "range", spec: ref, ...(p.file !== undefined ? { path: p.file } : {}) } as const)
							: p.file !== undefined
								? ({ kind: "file", path: p.file } as const)
								: ({ kind: "worktree" } as const);
				const parsed = await diff(exec, r.cwd, target, { signal });
				const summary = summarizeDiff(parsed);
				const text =
					parsed.files.length === 0
						? "No changes."
						: `${summary}\n\n${parsed.files
								.map((f) => {
									const head = `--- ${f.oldPath !== null && f.oldPath !== f.path ? `${f.oldPath} → ` : ""}${f.path} [${f.status} +${String(f.additions)}/-${String(f.deletions)}]`;
									if (f.binary) return `${head}\n(binary)`;
									const body = f.hunks.map((h) => [h.header, ...h.lines.map((l) => l.text)].join("\n")).join("\n");
									return `${head}\n${body}${f.noNewlineAtEof ? "\n(no newline at end of file)" : ""}`;
								})
								.join("\n\n")}`;
				return ok(text, { cwd: r.cwd, summary, diff: parsed });
			} catch (error) {
				return refuse(explain(error));
			}
		},
	});

	registerTool({
		name: "git_branches",
		namespace,
		annotations: readAnnotations,
		outputSchema: branchesSchema,
		label: "Git branches",
		description: "Local branches with upstream position and optional NUL-safe linked-worktree evidence.",
		parameters: Type.Object({
			path: Type.Optional(Type.String()),
			include_worktrees: Type.Optional(Type.Boolean({ description: "Also list linked worktrees." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const p = params as { path?: string; include_worktrees?: boolean };
			try {
				const r = await repoDir(p.path, ctx, signal);
				if ("error" in r) return refuse(r.error);
				const rows = await branches(exec, r.cwd, { signal });
				const trees = p.include_worktrees === true ? await worktrees(exec, r.cwd, { signal }) : [];
				const lines = rows.map(
					(b) =>
						`${b.current ? "* " : "  "}${b.name}  ${b.upstream ?? "no upstream"}` +
						`${b.ahead > 0 ? ` ahead ${String(b.ahead)}` : ""}${b.behind > 0 ? ` behind ${String(b.behind)}` : ""}` +
						`${b.subject === null ? "" : ` — ${b.subject}`}`,
				);
				if (trees.length > 0) {
					lines.push("", "worktrees:");
					for (const tree of trees) lines.push(`  ${displayPath(tree.path)}${tree.branch === null ? "" : ` (${tree.branch})`}`);
				}
				return ok(lines.join("\n") || "No branches.", { cwd: r.cwd, branches: rows, worktrees: trees });
			} catch (error) {
				return refuse(explain(error));
			}
		},
	});

	registerTool({
		name: "git_log",
		namespace,
		annotations: readAnnotations,
		outputSchema: logSchema,
		label: "Git log",
		description: "Commit SHA and subject rows for a validated revision or range, newest first.",
		parameters: Type.Object({
			from: Type.Optional(Type.String()),
			to: Type.Optional(Type.String({ description: "Defaults to HEAD." })),
			limit: Type.Optional(Type.Number()),
			path: Type.Optional(Type.String()),
			format: Type.Optional(StringEnum(["short", "full"] as const)),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const p = params as { from?: string; to?: string; limit?: number; path?: string; format?: "short" | "full" };
			try {
				const r = await repoDir(p.path, ctx, signal);
				if ("error" in r) return refuse(r.error);
				for (const [name, value] of [["from", p.from], ["to", p.to]] as const) {
					if (value !== undefined && value.trim() !== "" && !isSafeRevisionSpec(value)) {
						return refuse(`"${value}" is not a revision this tool will pass to git (${name}).`);
					}
				}
				const range = p.from === undefined ? (p.to ?? "HEAD") : `${p.from}..${p.to ?? "HEAD"}`;
				const limit = Math.max(1, Math.min(Math.trunc(p.limit ?? 50), MAX_LIMIT));
				const commits = await commitsBetween(exec, r.cwd, range, limit, { signal });
				const lines = commits.map((c) => p.format === "full" ? `${c.sha.slice(0, 8)}\n    ${c.subject}` : `${c.sha.slice(0, 8)} ${c.subject}`);
				return ok(commits.length === 0 ? "No commits in that range." : lines.join("\n"), { cwd: r.cwd, commits });
			} catch (error) {
				return refuse(explain(error));
			}
		},
	});

	registerTool({
		name: "git_inventory",
		namespace,
		annotations: readAnnotations,
		outputSchema: inventorySchema,
		label: "Git file inventory",
		description:
			"Neutral file membership below a required repository-root-relative literal pathspec: index-tracked, untracked, and present in HEAD.",
		parameters: Type.Object({
			prefix: Type.String({ description: "Required normalized repository-root-relative literal path or directory; use . for the root." }),
			path: Type.Optional(Type.String({ description: "A directory inside the repository." })),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const p = params as { prefix: string; path?: string };
			try {
				const r = await repoDir(p.path, ctx, signal);
				if ("error" in r) return refuse(r.error);
				const result = await inventory(exec, r.cwd, p.prefix, { signal });
				const lines = result.files.slice(0, MAX_LIMIT).map(
					(file) => `${displayPath(file.path)}  tracked=${String(file.tracked)} untracked=${String(file.untracked)} HEAD=${String(file.inHead)}`,
				);
				if (result.files.length > MAX_LIMIT) lines.push(`… and ${String(result.files.length - MAX_LIMIT)} more`);
				return ok(lines.join("\n") || "No files matched.", { cwd: r.cwd, inventory: result });
			} catch (error) {
				return refuse(explain(error));
			}
		},
	});
}

function displayPath(path: string): string {
	return JSON.stringify(path);
}

function explain(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
