import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import registerGit from "../extensions/index.ts";

let directory: string;
let repo: string;
let tools: Map<string, ToolDefinition>;

function git(...args: string[]) {
	return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
		cwd: repo,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
		},
	}).trim();
}

async function call(name: string, params: Record<string, unknown> = {}, signal = new AbortController().signal) {
	const tool = tools.get(name)!;
	const result = await tool.execute("contract", params, signal, undefined, { cwd: repo } as ExtensionToolContext);
	expect(tool.outputSchema).toBeDefined();
	expect(Value.Check(tool.outputSchema!, result.structuredContent)).toBe(true);
	expect(result.structuredContent).toEqual({
		...JSON.parse(JSON.stringify(result.details)),
		...(result.isError ? { error: result.content[0]?.type === "text" ? result.content[0].text : "" } : {}),
	});
	expect(result.content).toEqual([expect.objectContaining({ type: "text", text: expect.any(String) })]);
	return result;
}

beforeEach(() => {
	directory = realpathSync(mkdtempSync(join(tmpdir(), "pi-git-contract-")));
	repo = join(directory, "repo");
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.stubEnv("GIT_AUTHOR_NAME", "Contract Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "contract@example.invalid");
	vi.stubEnv("GIT_COMMITTER_NAME", "Contract Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "contract@example.invalid");
	execFileSync("git", ["-c", "core.hooksPath=/dev/null", "init", "--initial-branch=main", repo], { stdio: "ignore" });
	writeFileSync(join(repo, "file.txt"), "before\n");
	git("add", ".");
	git("commit", "-m", "Initial contract fixture");
	const registerTool = vi.fn<ExtensionAPI["registerTool"]>();
	const pi = {} as ExtensionAPI;
	Object.assign(pi, { registerTool });
	registerGit(pi);
	tools = new Map(registerTool.mock.calls.map(([tool]) => [tool.name, tool]));
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(directory, { recursive: true, force: true });
});

describe("native Git contracts", () => {
	it("declares only five closed-world read tools", () => {
		expect([...tools.keys()].sort()).toEqual([
			"git_branches",
			"git_diff",
			"git_inventory",
			"git_log",
			"git_status",
		]);
		for (const tool of tools.values()) {
			expect(tool.namespace?.name).toBe("git");
			expect(tool.outputSchema).toBeDefined();
			expect(tool.annotations).toEqual({
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			});
		}
	});

	it("returns status, diff, branch/worktree, log, and inventory evidence", async () => {
		git("branch", "feature");
		git("mv", "file.txt", "renamed.txt");
		writeFileSync(join(repo, "renamed.txt"), "before\nafter\n");
		mkdirSync(join(repo, "scope with space"));
		writeFileSync(join(repo, "scope with space", "untracked\nname.txt"), "untracked\n");

		const status = await call("git_status");
		expect(status.details).toMatchObject({
			cwd: repo,
			status: {
				isRepo: true,
				branch: "main",
				conflicted: false,
				files: expect.arrayContaining([
					expect.objectContaining({ path: "renamed.txt", oldPath: "file.txt", status: "renamed", staged: true }),
					expect.objectContaining({ path: "scope with space/untracked\nname.txt", status: "untracked" }),
				]),
			},
		});

		const diff = await call("git_diff");
		expect(diff.details).toMatchObject({ diff: { additions: 1, files: [expect.objectContaining({ path: "renamed.txt" })] } });
		const staged = await call("git_diff", { ref: "--staged" });
		expect(staged.details).toMatchObject({ diff: { files: [expect.objectContaining({ status: "renamed", oldPath: "file.txt" })] } });

		const branchResult = await call("git_branches", { include_worktrees: true });
		expect(branchResult.details).toMatchObject({
			branches: expect.arrayContaining([expect.objectContaining({ name: "main", current: true })]),
			worktrees: [{ path: repo, branch: "main", main: true, detached: false, locked: false }],
		});

		const log = await call("git_log", { format: "full" });
		expect(log.details).toEqual({
			cwd: repo,
			commits: [{ sha: git("rev-parse", "HEAD"), subject: "Initial contract fixture" }],
		});

		const inventory = await call("git_inventory", { prefix: "scope with space" });
		expect(inventory.details).toEqual({
			cwd: repo,
			inventory: {
				prefix: "scope with space",
				pathspec: ":(top,literal)scope with space",
				headExists: true,
				files: [{ path: "scope with space/untracked\nname.txt", tracked: false, untracked: true, inHead: false }],
			},
		});
	});

	it("treats empty reads as successful results", async () => {
		for (const [name, params, details] of [
			["git_diff", {}, { diff: { files: [], additions: 0, deletions: 0, truncated: false } }],
			["git_diff", { file: "absent.txt" }, { diff: { files: [] } }],
			["git_log", { from: "HEAD", to: "HEAD" }, { commits: [] }],
			["git_inventory", { prefix: "absent" }, { inventory: { files: [] } }],
		] as const) {
			const result = await call(name, params);
			expect(result.isError).not.toBe(true);
			expect(result.details).toMatchObject(details);
		}
	});

	it("returns schema-valid refusals outside a repository and on cancellation", async () => {
		for (const name of tools.keys()) {
			const params = name === "git_inventory" ? { path: directory, prefix: "." } : { path: directory };
			const result = await call(name, params);
			expect(result.isError).toBe(true);
			expect(result.details).toEqual({ refused: true });
		}
		const controller = new AbortController();
		controller.abort();
		const aborted = await call("git_status", {}, controller.signal);
		expect(aborted.isError).toBe(true);
		expect(aborted.content[0]).toMatchObject({ text: expect.stringContaining("aborted") });
	});

	it("refuses unsafe revisions and pathspecs without altering the repository", async () => {
		for (const [name, params] of [
			["git_diff", { ref: "--output=owned.txt" }],
			["git_log", { from: "--all" }],
			["git_log", { to: "HEAD;touch-owned" }],
			["git_inventory", { prefix: "../outside" }],
		] as const) {
			const result = await call(name, params);
			expect(result.isError).toBe(true);
			expect(result.details).toEqual({ refused: true });
		}
		expect(git("status", "--porcelain")).toBe("");
	});
});
