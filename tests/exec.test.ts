import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { assertGitCompleted, GitExecutionError, LocalGitExec } from "../src/exec.ts";

let root: string;
let fakeGit: string;

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "pi-git-exec-"));
	fakeGit = join(root, "fake-git.mjs");
	writeFileSync(
		fakeGit,
		`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("hang")) {
  setInterval(() => {}, 1000);
} else if (args.includes("output")) {
  process.stdout.write("x".repeat(1024 * 1024));
} else if (args.includes("inspect")) {
  process.stdout.write(JSON.stringify({
    args,
    env: {
      LANG: process.env.LANG,
      LC_ALL: process.env.LC_ALL,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
      GIT_ATTR_NOSYSTEM: process.env.GIT_ATTR_NOSYSTEM,
      GIT_DIR: process.env.GIT_DIR,
      GIT_TRACE: process.env.GIT_TRACE,
      GIT_LITERAL_PATHSPECS: process.env.GIT_LITERAL_PATHSPECS,
      GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT,
      GCM_INTERACTIVE: process.env.GCM_INTERACTIVE,
      GIT_PAGER: process.env.GIT_PAGER,
      PAGER: process.env.PAGER,
      GIT_OPTIONAL_LOCKS: process.env.GIT_OPTIONAL_LOCKS
    }
  }));
}
`,
	);
	chmodSync(fakeGit, 0o755);
});

afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("LocalGitExec bounds and process isolation", () => {
	it("uses a direct argv spawn with an isolated deterministic Git environment", async () => {
		const target = join(root, "must-not-exist");
		const hostile = `; touch ${target}`;
		vi.stubEnv("GIT_DIR", join(root, "redirected.git"));
		vi.stubEnv("GIT_TRACE", join(root, "trace.log"));
		vi.stubEnv("GIT_LITERAL_PATHSPECS", "1");
		const result = await new LocalGitExec({ bin: fakeGit }).run("git", ["inspect", hostile], { cwd: root });
		expect(result.code).toBe(0);
		expect(existsSync(target)).toBe(false);
		const inspected = JSON.parse(result.stdout) as { args: string[]; env: Record<string, string> };
		expect(inspected.args).toEqual(expect.arrayContaining([
			"--no-pager",
			"core.fsmonitor=false",
			`core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
			"inspect",
			hostile,
		]));
		expect(inspected.env).toEqual({
			LANG: "C",
			LC_ALL: "C",
			GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_COUNT: "0",
			GIT_ATTR_NOSYSTEM: "1",
			GIT_TERMINAL_PROMPT: "0",
			GCM_INTERACTIVE: "never",
			GIT_PAGER: "cat",
			PAGER: "cat",
			GIT_OPTIONAL_LOCKS: "0",
		});
	});

	it("aborts an in-flight process through AbortSignal", async () => {
		const controller = new AbortController();
		const promise = new LocalGitExec({ bin: fakeGit }).run("git", ["hang"], {
			cwd: root,
			timeoutMs: 5000,
			signal: controller.signal,
		});
		setTimeout(() => controller.abort(), 30);
		const result = await promise;
		expect(result.aborted).toBe(true);
		expect(result.timedOut).toBe(false);
		expect(() => assertGitCompleted(result, "fixture")).toThrowError(GitExecutionError);
	});

	it("times out an in-flight process", async () => {
		const result = await new LocalGitExec({ bin: fakeGit, defaultTimeoutMs: 30 }).run("git", ["hang"], { cwd: root });
		expect(result.timedOut).toBe(true);
		expect(result.aborted).toBe(false);
		expect(() => assertGitCompleted(result, "fixture")).toThrow(/timed out/);
	});

	it("caps captured output and terminates the producer", async () => {
		const result = await new LocalGitExec({ bin: fakeGit, defaultMaxBuffer: 1024 }).run("git", ["output"], { cwd: root });
		expect(Buffer.byteLength(result.stdout)).toBe(1024);
		expect(result.outputLimitExceeded).toBe(true);
		expect(() => assertGitCompleted(result, "fixture")).toThrow(/output limit/);
	});

	it("does not spawn when already aborted", async () => {
		const controller = new AbortController();
		controller.abort();
		const result = await new LocalGitExec({ bin: fakeGit }).run("git", ["inspect"], { cwd: root, signal: controller.signal });
		expect(result).toMatchObject({ aborted: true, stdout: "", stderr: "", code: null });
	});
});
