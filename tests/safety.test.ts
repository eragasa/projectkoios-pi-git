import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalGitExec } from "../src/exec.ts";
import { diff, inventory, status } from "../src/repo.ts";

let repo: string;
const env = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "Safety Test",
	GIT_AUTHOR_EMAIL: "safety@example.invalid",
	GIT_COMMITTER_NAME: "Safety Test",
	GIT_COMMITTER_EMAIL: "safety@example.invalid",
};

function git(...args: string[]): string {
	return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
		cwd: repo,
		encoding: "utf8",
		env,
	});
}

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "pi-git-safety-"));
	git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "file.txt"), "before\n");
	git("add", "file.txt");
	git("commit", "-qm", "initial");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(repo, { recursive: true, force: true });
});

describe("read fixtures do not execute repository-configured programs", () => {
	it("disables configured programs and strips inherited Git control variables", async () => {
		const fsmonitorMarker = join(repo, "fsmonitor-ran");
		const diffMarker = join(repo, "external-diff-ran");
		const traceMarker = join(repo, "inherited-git-trace");
		const fsmonitor = join(repo, "fsmonitor.sh");
		const externalDiff = join(repo, "external-diff.sh");
		writeFileSync(fsmonitor, `#!/bin/sh\ntouch ${JSON.stringify(fsmonitorMarker)}\nprintf '0\\n'\n`);
		writeFileSync(externalDiff, `#!/bin/sh\ntouch ${JSON.stringify(diffMarker)}\nexit 0\n`);
		chmodSync(fsmonitor, 0o755);
		chmodSync(externalDiff, 0o755);
		git("config", "core.fsmonitor", fsmonitor);
		git("config", "diff.external", externalDiff);
		writeFileSync(join(repo, "file.txt"), "after\n");
		vi.stubEnv("GIT_DIR", join(repo, "redirected.git"));
		vi.stubEnv("GIT_TRACE", traceMarker);
		vi.stubEnv("GIT_LITERAL_PATHSPECS", "1");

		const exec = new LocalGitExec();
		const state = await status(exec, repo);
		const patch = await diff(exec, repo, { kind: "worktree" });
		const files = await inventory(exec, repo, ".");

		expect(state.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: "file.txt", status: "modified" })]));
		expect(patch.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: "file.txt", additions: 1, deletions: 1 })]));
		expect(files.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: "file.txt", tracked: true, inHead: true })]));
		expect(existsSync(fsmonitorMarker)).toBe(false);
		expect(existsSync(diffMarker)).toBe(false);
		expect(existsSync(traceMarker)).toBe(false);
	});
});
