import { Theme, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import git from "../extensions/index.ts";

type Context = Parameters<NonNullable<ToolDefinition["renderResult"]>>[3];
const context = (overrides: Partial<Context> = {}): Context => ({
	args: {},
	toolCallId: "fixture",
	invalidate: vi.fn(),
	lastComponent: undefined,
	state: {},
	cwd: "/fixture",
	executionStarted: true,
	argsComplete: true,
	isPartial: false,
	expanded: false,
	showImages: false,
	isError: false,
	durationMs: 0,
	outputPad: 0,
	keyText: (keybinding) => String(keybinding),
	keyHint: (keybinding, description) => `${String(keybinding)} ${description}`,
	...overrides,
});

function palette(name: string | null) {
	const fg = vi.fn((token: string, text: string) => name === null ? text : `[${name}:${token}]${text}`);
	return { theme: { fg } as unknown as Theme, fg };
}

const tools = new Map<string, ToolDefinition>();
const api = { registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
git(api);

const hostile = "界面👩‍💻 e\u0301\x1b[2K\r\x1b]8;;https://evil\x07text\x1b]8;;\x07\u009b31m\t";
const long = `${hostile}${"漢字".repeat(100)}`;
const body = `BODY-BEGIN\n${long}\nBODY-END`;
const result = (details: Record<string, unknown>, text = body) => ({
	content: [{ type: "text" as const, text }],
	details,
	structuredContent: JSON.parse(JSON.stringify(details)),
});
const many = <T>(row: T) => Array.from({ length: 9 }, () => row);
const file = { path: long, status: "modified", additions: 2, deletions: 1 };
const fixtures: Record<string, Record<string, unknown>> = {
	git_status: { status: { branch: long, ahead: 2, behind: 1, files: many({ ...file, staged: true }), conflicted: false } },
	git_diff: { diff: { files: many(file) } },
	git_branches: { branches: many({ name: long, current: true, ahead: 2, behind: 1, upstream: "origin/main" }) },
	git_log: { commits: many({ sha: "12345678abcdef", subject: long }) },
	git_inventory: { inventory: { files: many({ path: long, tracked: true, untracked: false, inHead: true }) } },
};

function render(name: string, data: ReturnType<typeof result>, expanded = false, isPartial = false, theme = palette("dark").theme, ctx = context()) {
	const callback = tools.get(name)?.renderResult;
	expect(callback).toBeTypeOf("function");
	return callback!(data, { expanded, isPartial }, theme, ctx);
}

function bounded(lines: readonly string[], width: number) {
	expect(lines.length).toBeGreaterThan(0);
	for (const line of lines) {
		expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		expect(line).not.toMatch(/\x1b\[2K|\x1b\]|\r|\u009b/);
	}
}

describe("standalone native Git renderers", () => {
	it("registers exactly the five read-only tools", () => {
		expect([...tools.keys()].sort()).toEqual(["git_branches", "git_diff", "git_inventory", "git_log", "git_status"]);
	});

	for (const [name, tool] of tools) {
		it(`${name}: call, collapse, expand, partial, failure, theme, and reuse stay bounded`, () => {
			const dark = palette("dark");
			const light = palette("light");
			const value = result(fixtures[name]!);
			const original = structuredClone(value);
			const collapsed = render(name, value, false, false, dark.theme);
			expect(collapsed).toBeInstanceOf(Text);
			const expanded = render(name, value, true, false, dark.theme);
			const partial = render(name, value, false, true, dark.theme);
			const failed = render(name, { ...result({ refused: true }, "The read was aborted safely."), isError: true } as unknown as ReturnType<typeof result>, true, false, dark.theme);

			for (const width of [20, 60, 80, 120]) {
				const call = tool.renderCall!({ path: long, prefix: long, ref: long }, dark.theme, context());
				bounded(call.render(width), width);
				expect(call.render(width)).toHaveLength(1);
				for (const component of [collapsed, expanded, partial, failed]) bounded(component.render(width), width);
				expect(collapsed.render(width).length).toBeLessThanOrEqual(7);
				expect(expanded.render(width).length).toBeLessThanOrEqual(200);
				if (width >= 60) {
					expect(partial.render(width)[0]).toContain("partial");
					expect(failed.render(width)[0]).toContain("error");
				}
				expect(failed.render(width).join("\n")).not.toMatch(/clean|no changes/);
			}

			expect(dark.fg.mock.calls.map(([token]) => token)).toContain("accent");
			const reused = render(name, value, true, false, light.theme, context({ lastComponent: collapsed }));
			expect(reused).toBe(collapsed);
			expect(reused.render(80).join("\n")).toContain("light:");
			expect(reused.render(80).join("\n")).not.toContain("dark:");
			expect(value).toEqual(original);
		});
	}

	it("expanded errors preserve diagnostics and remediation", () => {
		const diagnostic = `DIAGNOSTIC ${"x".repeat(200)}\nREMEDIATION retry with a smaller prefix`;
		for (const name of tools.keys()) {
			const rows = render(name, result({ refused: true }, diagnostic), true, false, palette(null).theme, context({ isError: true }))
				.render(60)
				.map((row) => stripTerminalSequences(row).trimEnd())
				.join("\n");
			expect(rows).toContain("REMEDIATION retry with a smaller prefix");
			expect(rows.replace(/\s/g, "")).toContain("x".repeat(200));
		}
	});
});
