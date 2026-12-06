import { type ParsedDiff, parseDiff } from "./diff.ts";
import {
	assertGitCompleted,
	assertGitSucceeded,
	type GitExec,
} from "./exec.ts";

export interface ReadOptions {
	signal?: AbortSignal;
}

export interface FileChange {
	path: string;
	status: string;
	staged: boolean;
	oldPath: string | null;
}

export interface RepoStatus {
	isRepo: boolean;
	branch: string | null;
	detached: boolean;
	ahead: number;
	behind: number;
	upstream: string | null;
	files: FileChange[];
	conflicted: boolean;
	conflictPaths: string[];
}

export interface BranchInfo {
	name: string;
	current: boolean;
	upstream: string | null;
	ahead: number;
	behind: number;
	subject: string | null;
	at: number | null;
}

export interface WorktreeInfo {
	path: string;
	branch: string | null;
	main: boolean;
	detached: boolean;
	locked: boolean;
}

export interface FileInventoryEntry {
	path: string;
	tracked: boolean;
	untracked: boolean;
	inHead: boolean;
}

export interface FileInventory {
	prefix: string;
	pathspec: string;
	headExists: boolean;
	files: FileInventoryEntry[];
}

export interface InventoryOptions extends ReadOptions {
	maxBuffer?: number;
}

const T = 15_000;
const DIFF_MAX_BUFFER = 64 * 1024 * 1024;

export async function status(exec: GitExec, cwd: string, opts: ReadOptions = {}): Promise<RepoStatus> {
	const result = await exec.run(
		"git",
		["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"],
		{ cwd, timeoutMs: T, signal: opts.signal },
	);
	assertGitCompleted(result, "git status");

	if (result.code !== 0) return emptyStatus();

	const out = emptyStatus();
	out.isRepo = true;
	const records = splitNul(result.stdout);

	for (let i = 0; i < records.length; i++) {
		const line = records[i] as string;

		if (line.startsWith("# branch.head ")) {
			const head = line.slice("# branch.head ".length);
			if (head === "(detached)") out.detached = true;
			else out.branch = head;
			continue;
		}
		if (line.startsWith("# branch.upstream ")) {
			out.upstream = line.slice("# branch.upstream ".length);
			continue;
		}
		if (line.startsWith("# branch.ab ")) {
			const ab = line.slice("# branch.ab ".length).split(" ");
			out.ahead = Math.abs(Number(ab[0] ?? 0));
			out.behind = Math.abs(Number(ab[1] ?? 0));
			continue;
		}
		if (line.startsWith("#")) continue;

		const kind = line.charAt(0);
		if (kind === "1") {
			const parts = line.split(" ");
			const xy = parts[1] ?? "..";
			const path = parts.slice(8).join(" ");
			out.files.push({
				path,
				status: describeXY(xy),
				staged: (xy.charAt(0) || ".") !== ".",
				oldPath: null,
			});
			continue;
		}
		if (kind === "2") {
			const parts = line.split(" ");
			const xy = parts[1] ?? "..";
			const path = parts.slice(9).join(" ");
			const oldPath = records[i + 1] ?? null;
			i++;
			out.files.push({
				path,
				status: "renamed",
				staged: (xy.charAt(0) || ".") !== ".",
				oldPath,
			});
			continue;
		}
		if (kind === "u") {
			const parts = line.split(" ");
			const path = parts.slice(10).join(" ");
			out.conflicted = true;
			out.conflictPaths.push(path);
			out.files.push({ path, status: "conflicted", staged: false, oldPath: null });
			continue;
		}
		if (kind === "?") {
			out.files.push({ path: line.slice(2), status: "untracked", staged: false, oldPath: null });
		}
	}

	return out;
}

function emptyStatus(): RepoStatus {
	return {
		isRepo: false,
		branch: null,
		detached: false,
		ahead: 0,
		behind: 0,
		upstream: null,
		files: [],
		conflicted: false,
		conflictPaths: [],
	};
}

function describeXY(xy: string): string {
	const x = xy.charAt(0);
	const y = xy.charAt(1);
	const code = x !== "." ? x : y;
	switch (code) {
		case "M":
			return "modified";
		case "A":
			return "added";
		case "D":
			return "deleted";
		case "R":
			return "renamed";
		case "C":
			return "copied";
		case "T":
			return "type changed";
		case "U":
			return "conflicted";
		default:
			return "modified";
	}
}

export interface DiffTarget {
	kind: "worktree" | "staged" | "range" | "file";
	spec?: string;
	path?: string;
}

const REVISION = /^[A-Za-z0-9._/@^~{}+-]{1,200}$/;

export function isSafeRevisionSpec(spec: string): boolean {
	if (spec === "" || spec.startsWith("-")) return false;
	return REVISION.test(spec);
}

export async function diff(
	exec: GitExec,
	cwd: string,
	target: DiffTarget,
	opts: { maxLinesPerFile?: number; maxFiles?: number; signal?: AbortSignal } = {},
): Promise<ParsedDiff> {
	const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M", "-C", "--find-renames"];

	if (target.kind === "staged") args.push("--cached");
	if (target.kind === "range" && target.spec !== undefined) {
		if (!isSafeRevisionSpec(target.spec)) {
			throw new Error(
				`refusing to use ${JSON.stringify(target.spec)} as a git revision: it must look like a ref or a range`,
			);
		}
		args.push(target.spec);
	}
	if (target.path !== undefined) args.push("--", target.path);

	const result = await exec.run("git", args, {
		cwd,
		timeoutMs: T,
		maxBuffer: DIFF_MAX_BUFFER,
		signal: opts.signal,
	});
	assertGitSucceeded(result, "git diff");
	return parseDiff(result.stdout, opts);
}

export async function branches(exec: GitExec, cwd: string, opts: ReadOptions = {}): Promise<BranchInfo[]> {
	const separator = "\u0001";
	const result = await exec.run(
		"git",
		[
			"for-each-ref",
			"--sort=-committerdate",
			`--format=%(refname:short)${separator}%(HEAD)${separator}%(upstream:short)${separator}%(upstream:track)${separator}%(contents:subject)${separator}%(committerdate:unix)`,
			"refs/heads/",
		],
		{ cwd, timeoutMs: T, signal: opts.signal },
	);
	assertGitCompleted(result, "git branch listing");
	if (result.code !== 0) return [];

	return result.stdout
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const [name, head, upstream, track, subject, date] = line.split(separator);
			const ab = parseTrack(track ?? "");
			return {
				name: name ?? "",
				current: (head ?? "").trim() === "*",
				upstream: upstream !== undefined && upstream !== "" ? upstream : null,
				ahead: ab.ahead,
				behind: ab.behind,
				subject: subject !== undefined && subject !== "" ? subject : null,
				at: date !== undefined && date !== "" ? Number(date) * 1000 : null,
			};
		});
}

function parseTrack(track: string): { ahead: number; behind: number } {
	const ahead = /ahead (\d{1,9})/.exec(track);
	const behind = /behind (\d{1,9})/.exec(track);
	return {
		ahead: ahead === null ? 0 : Number(ahead[1]),
		behind: behind === null ? 0 : Number(behind[1]),
	};
}

export async function worktrees(exec: GitExec, cwd: string, opts: ReadOptions = {}): Promise<WorktreeInfo[]> {
	const result = await exec.run("git", ["worktree", "list", "--porcelain", "-z"], {
		cwd,
		timeoutMs: T,
		signal: opts.signal,
	});
	assertGitCompleted(result, "git worktree listing");
	return result.code === 0 ? parseWorktreesPorcelainZ(result.stdout) : [];
}

export function parseWorktreesPorcelainZ(raw: string): WorktreeInfo[] {
	const out: WorktreeInfo[] = [];
	let current: Partial<WorktreeInfo> & { path?: string } = {};

	const flush = () => {
		if (current.path !== undefined) {
			out.push({
				path: current.path,
				branch: current.branch ?? null,
				main: out.length === 0,
				detached: current.detached ?? false,
				locked: current.locked ?? false,
			});
		}
		current = {};
	};

	for (const record of raw.split("\0")) {
		if (record === "") {
			flush();
			continue;
		}
		if (record.startsWith("worktree ")) current.path = record.slice("worktree ".length);
		else if (record.startsWith("branch ")) {
			current.branch = record.slice("branch ".length).replace(/^refs\/heads\//, "");
		} else if (record === "detached") current.detached = true;
		else if (record.startsWith("locked")) current.locked = true;
	}
	flush();
	return out;
}

export async function inventory(
	exec: GitExec,
	cwd: string,
	prefix: string,
	opts: InventoryOptions = {},
): Promise<FileInventory> {
	const pathspec = literalPathspec(prefix);
	const common = { cwd, timeoutMs: T, maxBuffer: opts.maxBuffer, signal: opts.signal };

	const trackedResult = await exec.run("git", ["ls-files", "--cached", "-z", "--", pathspec], common);
	assertGitSucceeded(trackedResult, "git tracked-file inventory");

	const untrackedResult = await exec.run(
		"git",
		["ls-files", "--others", "--exclude-standard", "-z", "--", pathspec],
		common,
	);
	assertGitSucceeded(untrackedResult, "git untracked-file inventory");

	const headCheck = await exec.run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], common);
	assertGitCompleted(headCheck, "git HEAD lookup");
	if (headCheck.code !== 0 && headCheck.code !== 1) assertGitSucceeded(headCheck, "git HEAD lookup");
	const headExists = headCheck.code === 0;
	let headPaths: string[] = [];
	if (headExists) {
		const headResult = await exec.run("git", ["ls-tree", "-r", "-z", "--name-only", "HEAD", "--", pathspec], common);
		assertGitSucceeded(headResult, "git HEAD-file inventory");
		headPaths = splitNul(headResult.stdout);
	}

	const tracked = new Set(splitNul(trackedResult.stdout));
	const untracked = new Set(splitNul(untrackedResult.stdout));
	const inHead = new Set(headPaths);
	const paths = new Set([...tracked, ...untracked, ...inHead]);
	const files = [...paths]
		.sort(comparePaths)
		.map((path) => ({
			path,
			tracked: tracked.has(path),
			untracked: untracked.has(path),
			inHead: inHead.has(path),
		}));

	return { prefix, pathspec, headExists, files };
}

export function literalPathspec(prefix: string): string {
	if (prefix === "") throw new Error("inventory prefix must not be empty; use . for the repository root");
	if (prefix.includes("\0")) throw new Error("inventory prefix must not contain NUL");
	if (prefix.length > 4096) throw new Error("inventory prefix is too long");
	if (prefix.startsWith("/") || prefix.startsWith("\\\\") || /^[A-Za-z]:/.test(prefix)) {
		throw new Error("inventory prefix must be relative to the repository root");
	}
	const parts = prefix.split("/");
	if (
		prefix !== "." &&
		parts.some((part, index) => part === "." || part === ".." || (part === "" && index !== parts.length - 1))
	) {
		throw new Error("inventory prefix must use a normalized repository-root-relative path");
	}
	return prefix === "." ? ":(top,literal)" : `:(top,literal)${prefix}`;
}

export async function headCommit(
	exec: GitExec,
	cwd: string,
	opts: ReadOptions = {},
): Promise<{ sha: string; subject: string } | null> {
	const result = await exec.run("git", ["log", "-1", "--format=%H%x01%s"], {
		cwd,
		timeoutMs: T,
		signal: opts.signal,
	});
	assertGitCompleted(result, "git HEAD commit lookup");
	if (result.code !== 0) return null;
	const [sha, subject] = result.stdout.trim().split("\u0001");
	if (sha === undefined || sha === "") return null;
	return { sha, subject: subject ?? "" };
}

export async function commitsBetween(
	exec: GitExec,
	cwd: string,
	range: string,
	limit = 50,
	opts: ReadOptions = {},
): Promise<{ sha: string; subject: string }[]> {
	if (!isSafeRevisionSpec(range)) {
		throw new Error(
			`refusing to use ${JSON.stringify(range)} as a git range: it must look like a ref or a range`,
		);
	}
	const result = await exec.run(
		"git",
		["log", `--max-count=${String(limit)}`, "--format=%H%x01%s", range],
		{ cwd, timeoutMs: T, signal: opts.signal },
	);
	assertGitCompleted(result, "git log");
	if (result.code !== 0) return [];
	return result.stdout
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const [sha, subject] = line.split("\u0001");
			return { sha: sha ?? "", subject: subject ?? "" };
		});
}

export async function remoteUrl(exec: GitExec, cwd: string, opts: ReadOptions = {}): Promise<string | null> {
	const result = await exec.run("git", ["remote", "get-url", "origin"], {
		cwd,
		timeoutMs: T,
		signal: opts.signal,
	});
	assertGitCompleted(result, "git remote lookup");
	if (result.code !== 0) return null;
	const url = result.stdout.trim();
	return url === "" ? null : url;
}

export function parseRepoSlug(url: string | null): string | null {
	if (url === null) return null;
	const cleaned = url.replace(/\.git$/, "");
	const https = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)$/.exec(cleaned);
	if (https !== null) return https[1] ?? null;
	const sshColon = /^[^@]+@[^:]+:([^/]+\/[^/]+)$/.exec(cleaned);
	if (sshColon !== null) return sshColon[1] ?? null;
	const sshProto = /^ssh:\/\/[^/]+\/([^/]+\/[^/]+)$/.exec(cleaned);
	if (sshProto !== null) return sshProto[1] ?? null;
	return null;
}

function splitNul(raw: string): string[] {
	const records = raw.split("\0");
	if (records.at(-1) === "") records.pop();
	return records;
}

function comparePaths(a: string, b: string): number {
	return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
