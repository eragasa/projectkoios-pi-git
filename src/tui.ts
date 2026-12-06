import type { Theme as NativeTheme, ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import {
	Text as NativeText,
	stripTerminalSequences,
	truncateToWidth,
	wrapTextWithAnsi,
	visibleWidth,
} from "@earendil-works/pi-tui";

export interface RenderedComponent {
	render(width: number): readonly string[];
	invalidate(): void;
}

type RenderContext = { lastComponent?: RenderedComponent; isError?: boolean };
type Options = Partial<ToolRenderResultOptions>;
type Tone = "accent" | "success" | "warning" | "error" | "muted";
type Result = {
	content?: { type: string; text?: string }[];
	details?: Record<string, unknown>;
	isError?: boolean;
};

class NativeRows extends NativeText {
	constructor(public lines: (width: number) => string[]) {
		super("", 0, 0);
	}
	override render(width: number): readonly string[] {
		const w = Math.max(1, width);
		this.setText(this.lines(w).map((line) => truncateToWidth(line, w)).join("\n"));
		const rows = super.render(w);
		return rows.length <= 200 ? rows : [...rows.slice(0, 199), truncateToWidth("… more in tool content", w)];
	}
}

export function component(lines: (width: number) => string[], context?: RenderContext): RenderedComponent {
	if (context?.lastComponent instanceof NativeRows) {
		context.lastComponent.lines = lines;
		context.lastComponent.invalidate();
		return context.lastComponent;
	}
	return new NativeRows(lines);
}

export function plain(value: string): string {
	return stripTerminalSequences(value).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
}

function one(value: string): string {
	return plain(value).replace(/\s+/g, " ").trim();
}

function color(theme: NativeTheme | undefined, tone: Tone, text: string): string {
	return theme?.fg(tone, text) ?? text;
}

function preview(rows: string[], expanded?: boolean): string[] {
	return expanded || rows.length <= 5 ? rows : [...rows.slice(0, 5), `… ${String(rows.length - 5)} more · expand`];
}

function text(result: Result): string {
	return (result.content ?? []).filter((item) => item.type === "text").map((item) => item.text ?? "").join("\n");
}

function failure(result: Result, options: Options, theme?: NativeTheme, context?: RenderContext) {
	if (!(result.isError || context?.isError || result.details?.refused || result.details?.error)) return;
	const message = plain(text(result) || String(result.details?.error ?? "Tool failed"));
	return component(
		(width) => options.expanded
			? [color(theme, "error", "error"), ...wrapTextWithAnsi(message, width).map((line) => color(theme, "error", line))]
			: [color(theme, "error", `error · ${one(message)}`)],
		context,
	);
}

function finish(
	result: Result,
	summary: string,
	rows: (width: number) => string[],
	options: Options,
	theme?: NativeTheme,
	context?: RenderContext,
	tone: Tone = "success",
	full?: (width: number) => string[],
) {
	return component(
		(width) => [
			color(theme, options.isPartial ? "warning" : tone, `${options.isPartial ? "partial · " : ""}${one(summary)}`),
			...preview(options.expanded && full ? full(width).flatMap((line) => wrapTextWithAnsi(line, width)) : rows(width), options.expanded),
		],
		context,
	);
}

export function statusLines(
	status: {
		branch: string | null;
		ahead: number;
		behind: number;
		files: { path: string; status: string; staged: boolean }[];
		conflicted: boolean;
	},
	width: number,
	theme?: NativeTheme,
): string[] {
	const head = `${status.branch === null ? "(detached)" : one(status.branch)}${status.ahead ? ` ↑${String(status.ahead)}` : ""}${status.behind ? ` ↓${String(status.behind)}` : ""}`;
	return [
		color(theme, "accent", head),
		...(status.conflicted ? [color(theme, "error", "conflicts unresolved")] : []),
		...(status.files.length
			? status.files.map((file) => truncateToWidth(`${color(theme, "muted", one(file.status))} ${one(file.path)}${file.staged ? " (staged)" : " (unstaged)"}`, width))
			: [color(theme, "success", "clean")]),
	];
}

export function branchLines(
	rows: { name: string; current: boolean; ahead: number; behind: number; upstream: string | null }[],
	width: number,
	theme?: NativeTheme,
): string[] {
	return rows.length
		? rows.map((row) => truncateToWidth(`${row.current ? "* " : ""}${one(row.name)} ${color(theme, "muted", `${row.upstream === null ? "no upstream" : one(row.upstream)}${row.ahead ? ` ↑${String(row.ahead)}` : ""}${row.behind ? ` ↓${String(row.behind)}` : ""}`)}`, width))
		: [color(theme, "muted", "no branches")];
}

export function diffLines(
	files: { path: string; status: string; additions: number; deletions: number }[],
	width: number,
	theme?: NativeTheme,
): string[] {
	return files.length
		? files.map((file) => truncateToWidth(`${one(file.path)} ${color(theme, "success", `+${String(file.additions)}`)}/${color(theme, "error", `−${String(file.deletions)}`)} ${color(theme, "muted", one(file.status))}`, width))
		: [color(theme, "muted", "no changes")];
}

export function inventoryLines(
	files: { path: string; tracked: boolean; untracked: boolean; inHead: boolean }[],
	width: number,
	theme?: NativeTheme,
): string[] {
	return files.length
		? files.map((file) => {
				const states = [file.tracked ? "tracked" : null, file.untracked ? "untracked" : null, file.inHead ? "HEAD" : null]
					.filter((value): value is string => value !== null)
					.join(" · ");
				return truncateToWidth(`${one(file.path)} ${color(theme, "muted", states)}`, width);
			})
		: [color(theme, "muted", "no files")];
}

export function renderToolCall(
	tool: string,
	args: Record<string, unknown>,
	theme?: NativeTheme,
	context?: RenderContext,
): RenderedComponent {
	const target = [args.path, args.prefix, args.ref, args.file, args.from, args.to]
		.filter((value) => typeof value === "string")
		.map((value) => one(String(value)))
		.join(" · ");
	return component(() => [`${color(theme, "accent", tool.replace("git_", "git "))}${target ? ` ${color(theme, "muted", target)}` : ""}`], context);
}

export function renderToolResult(
	tool: string,
	value: unknown,
	options: Options = {},
	theme?: NativeTheme,
	context?: RenderContext,
): RenderedComponent {
	const result = (value ?? {}) as Result;
	const error = failure(result, options, theme, context);
	if (error) return error;
	const details = result.details as
		| {
			status?: Parameters<typeof statusLines>[0];
			diff?: { files: Parameters<typeof diffLines>[0] };
			branches?: Parameters<typeof branchLines>[0];
			commits?: { sha: string; subject: string }[];
			inventory?: { files: Parameters<typeof inventoryLines>[0] };
		}
		| undefined;
	const full = () => plain(text(result)).split("\n");

	if (tool === "git_status" && details?.status) {
		const status = details.status;
		return finish(
			result,
			`${status.conflicted ? "conflicts unresolved" : status.files.length ? `${String(status.files.length)} changes` : "clean"} · ${status.branch ?? "(detached)"}`,
			(width) => status.files.length ? statusLines(status, width, theme).slice(status.conflicted ? 2 : 1) : [],
			options,
			theme,
			context,
			status.conflicted ? "error" : "success",
			full,
		);
	}
	if (tool === "git_diff" && details?.diff) {
		return finish(result, details.diff.files.length ? `${String(details.diff.files.length)} changed files` : "no changes", (width) => details.diff!.files.length ? diffLines(details.diff!.files, width, theme) : [], options, theme, context, "success", full);
	}
	if (tool === "git_branches" && details?.branches) {
		return finish(result, details.branches.length ? `${String(details.branches.length)} branches` : "no branches", (width) => details.branches!.length ? branchLines(details.branches!, width, theme) : [], options, theme, context, "success", full);
	}
	if (tool === "git_log" && details?.commits) {
		return finish(result, details.commits.length ? `${String(details.commits.length)} commits` : "no commits in that range", () => details.commits!.map((commit) => `${color(theme, "accent", one(commit.sha.slice(0, 8)))} ${one(commit.subject)}`), options, theme, context, "success", full);
	}
	if (tool === "git_inventory" && details?.inventory) {
		return finish(result, details.inventory.files.length ? `${String(details.inventory.files.length)} files` : "no matching files", (width) => details.inventory!.files.length ? inventoryLines(details.inventory!.files, width, theme) : [], options, theme, context, "success", full);
	}
	return finish(result, text(result) ? one(text(result).split("\n")[0] ?? "") : options.isPartial ? "loading git result" : "no result data", () => [], options, theme, context, "muted");
}

export function row(primary: string, body: string, metadata: string, width: number, theme?: NativeTheme): string {
	const head = truncateToWidth(one(primary), Math.max(1, Math.floor(width / 3)), "…");
	const meta = truncateToWidth(one(metadata), Math.max(1, Math.floor(width / 2)), "…");
	const room = Math.max(0, width - visibleWidth(head) - visibleWidth(meta) - 2);
	return truncateToWidth(`${color(theme, "accent", head)} ${truncateToWidth(one(body), room, "…")} ${color(theme, "muted", meta)}`, width, "…");
}
