import { spawn } from "node:child_process";

export interface GitRunOptions {
	cwd: string;
	timeoutMs?: number;
	maxBuffer?: number;
	signal?: AbortSignal;
}

export interface GitRunResult {
	stdout: string;
	stderr: string;
	code: number | null;
	exitSignal: NodeJS.Signals | null;
	timedOut: boolean;
	aborted: boolean;
	outputLimitExceeded: boolean;
}

export interface GitExec {
	run(command: "git", args: readonly string[], opts: GitRunOptions): Promise<GitRunResult>;
}

export interface LocalGitOptions {
	bin?: string;
	defaultTimeoutMs?: number;
	defaultMaxBuffer?: number;
	killGraceMs?: number;
}

export const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_KILL_GRACE_MS = 250;
const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

const FIXED_GIT_ARGS = [
	"--no-pager",
	"-c",
	"core.fsmonitor=false",
	"-c",
	`core.hooksPath=${NULL_DEVICE}`,
] as const;

export class GitExecutionError extends Error {
	constructor(
		message: string,
		readonly reason: "aborted" | "timeout" | "output-limit" | "failed",
		readonly result: GitRunResult,
	) {
		super(message);
		this.name = "GitExecutionError";
	}
}

export class LocalGitExec implements GitExec {
	constructor(private readonly opts: LocalGitOptions = {}) {}

	async run(command: "git", args: readonly string[], opts: GitRunOptions): Promise<GitRunResult> {
		if (command !== "git") {
			throw new TypeError(`LocalGitExec only executes git, not ${JSON.stringify(command)}`);
		}

		const maxBuffer = opts.maxBuffer ?? this.opts.defaultMaxBuffer ?? DEFAULT_MAX_BUFFER;
		const timeoutMs = opts.timeoutMs ?? this.opts.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
		if (!Number.isSafeInteger(maxBuffer) || maxBuffer < 1) throw new RangeError("maxBuffer must be positive");
		if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError("timeoutMs must be positive");

		if (opts.signal?.aborted === true) {
			return emptyResult({ aborted: true });
		}

		return await new Promise((resolve) => {
			let stdoutBytes = 0;
			let stderrBytes = 0;
			const stdout: Buffer[] = [];
			const stderr: Buffer[] = [];
			let timedOut = false;
			let aborted = false;
			let outputLimitExceeded = false;
			let settled = false;
			let terminationRequested = false;
			let forceKillTimer: NodeJS.Timeout | undefined;

			const child = spawn(this.opts.bin ?? command, [...FIXED_GIT_ARGS, ...args], {
				cwd: opts.cwd,
				stdio: ["ignore", "pipe", "pipe"],
				env: gitEnvironment(),
			});

			const terminate = () => {
				if (terminationRequested || child.exitCode !== null || child.signalCode !== null) return;
				terminationRequested = true;
				child.kill("SIGTERM");
				forceKillTimer = setTimeout(() => child.kill("SIGKILL"), this.opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
				forceKillTimer.unref();
			};

			const append = (chunk: Buffer, target: Buffer[], used: number): number => {
				const remaining = maxBuffer - used;
				if (remaining <= 0) {
					outputLimitExceeded = true;
					terminate();
					return used;
				}
				if (chunk.length <= remaining) {
					target.push(chunk);
					return used + chunk.length;
				}
				target.push(chunk.subarray(0, remaining));
				outputLimitExceeded = true;
				terminate();
				return maxBuffer;
			};

			child.stdout?.on("data", (chunk: Buffer) => {
				stdoutBytes = append(chunk, stdout, stdoutBytes);
			});
			child.stderr?.on("data", (chunk: Buffer) => {
				stderrBytes = append(chunk, stderr, stderrBytes);
			});

			const timeout = setTimeout(() => {
				if (terminationRequested) return;
				timedOut = true;
				terminate();
			}, timeoutMs);
			timeout.unref();

			const onAbort = () => {
				if (terminationRequested) return;
				aborted = true;
				clearTimeout(timeout);
				terminate();
			};
			opts.signal?.addEventListener("abort", onAbort, { once: true });
			if (opts.signal?.aborted === true) onAbort();

			const finish = (code: number | null, exitSignal: NodeJS.Signals | null, spawnError?: Error) => {
				if (settled) return;
				settled = true;
				clearTimeout(timeout);
				if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
				opts.signal?.removeEventListener("abort", onAbort);
				if (spawnError !== undefined && stderrBytes < maxBuffer) {
					stderrBytes = append(Buffer.from(spawnError.message), stderr, stderrBytes);
				}
				resolve({
					stdout: Buffer.concat(stdout, stdoutBytes).toString("utf8"),
					stderr: Buffer.concat(stderr, stderrBytes).toString("utf8"),
					code,
					exitSignal,
					timedOut,
					aborted,
					outputLimitExceeded,
				});
			};

			child.once("error", (error) => finish(null, null, error));
			child.once("close", (code, exitSignal) => finish(code, exitSignal));
		});
	}
}

function gitEnvironment(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const key of Object.keys(env)) {
		if (key.startsWith("GIT_")) delete env[key];
	}
	return {
		...env,
		LANG: "C",
		LC_ALL: "C",
		GIT_CONFIG_GLOBAL: NULL_DEVICE,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_COUNT: "0",
		GIT_ATTR_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
		GCM_INTERACTIVE: "never",
		GIT_PAGER: "cat",
		PAGER: "cat",
		GIT_OPTIONAL_LOCKS: "0",
	};
}

function emptyResult(overrides: Partial<GitRunResult> = {}): GitRunResult {
	return {
		stdout: "",
		stderr: "",
		code: null,
		exitSignal: null,
		timedOut: false,
		aborted: false,
		outputLimitExceeded: false,
		...overrides,
	};
}

export function assertGitCompleted(result: GitRunResult, operation: string): void {
	if (result.aborted) throw new GitExecutionError(`${operation} was aborted`, "aborted", result);
	if (result.timedOut) throw new GitExecutionError(`${operation} timed out`, "timeout", result);
	if (result.outputLimitExceeded) {
		throw new GitExecutionError(`${operation} exceeded its output limit`, "output-limit", result);
	}
}

export function assertGitSucceeded(result: GitRunResult, operation: string): void {
	assertGitCompleted(result, operation);
	if (result.code !== 0) {
		const diagnostic = result.stderr.trim();
		throw new GitExecutionError(
			`${operation} failed${result.code === null ? "" : ` with exit code ${String(result.code)}`}${diagnostic === "" ? "" : `: ${diagnostic}`}`,
			"failed",
			result,
		);
	}
}

export async function isRepository(exec: GitExec, cwd: string, signal?: AbortSignal): Promise<boolean> {
	const result = await exec.run("git", ["rev-parse", "--is-inside-work-tree"], {
		cwd,
		timeoutMs: 5000,
		signal,
	});
	assertGitCompleted(result, "git repository detection");
	return result.code === 0 && result.stdout.trim() === "true";
}

export async function repositoryRoot(exec: GitExec, cwd: string, signal?: AbortSignal): Promise<string | null> {
	const result = await exec.run("git", ["rev-parse", "--show-toplevel"], {
		cwd,
		timeoutMs: 5000,
		signal,
	});
	assertGitCompleted(result, "git repository root lookup");
	const out = result.stdout.trim();
	return result.code === 0 && out !== "" ? out : null;
}
