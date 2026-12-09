/**
 * pi-show-timestamp: minute timestamps ("MM-DD HH:MM", with the year when it is not the current one) in the transcript.
 *
 * - A right-aligned line after each user prompt and each time the agent settles. These are custom
 *   session entries: stored in the session, never sent to the LLM.
 * - The same timestamp at the end of each tool row's "Took 1.2s" line.
 *
 * /show-timestamp on|off shows or hides both. The choice is saved in <agent dir>/show-timestamp.json.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Component, type TUI, visibleWidth } from "@earendil-works/pi-tui";

// Right margin so the stamp is not covered by the scrollbar.
const RIGHT_MARGIN = 1;
const ENTRY_TYPE = "turn-timestamp";
const WIDGET_KEY = "show-timestamp-tui-probe";
// biome-ignore lint/suspicious/noControlCharactersInRegex: matches ANSI SGR and OSC 8 escape sequences
const ANSI = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07]*\x07/g;

function formatMinute(ms: number): string {
	const d = new Date(ms);
	const p = (n: number) => String(n).padStart(2, "0");
	const year = d.getFullYear() === new Date().getFullYear() ? "" : `${d.getFullYear()}-`;
	return `${year}${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function rightAlign(left: string, right: string, width: number): string | undefined {
	const gap = width - visibleWidth(left) - visibleWidth(right);
	return gap >= 1 ? left + " ".repeat(gap) + right : undefined;
}

export default function (pi: ExtensionAPI) {
	const settingsPath = join(getAgentDir(), "show-timestamp.json");
	let enabled = true;
	try {
		enabled = JSON.parse(readFileSync(settingsPath, "utf8")).enabled !== false;
	} catch {
		// No saved choice yet.
	}

	let tui: TUI | undefined;
	// True only while refresh() rebuilds the transcript with timestamps off: the entry renderer then
	// returns nothing, which makes Pi drop the entry's row together with the blank line above it.
	let collapsing = false;

	function refresh() {
		if (!tui) return;
		collapsing = !enabled;
		try {
			tui.invalidate();
		} finally {
			collapsing = false;
		}
		tui.requestRender();
	}

	pi.registerEntryRenderer<{ at: number }>(ENTRY_TYPE, (entry, _options, theme) => {
		if (!entry.data || collapsing) return undefined;
		const text = theme.fg("dim", formatMinute(entry.data.at));
		let collapseRequested = false;
		return {
			render(width: number) {
				if (enabled) return [" ".repeat(Math.max(0, width - RIGHT_MARGIN - visibleWidth(text))) + text];
				// Pi built this row while timestamps are off (new entry, restored session, expand toggle),
				// so its blank line is showing. Collapse it once; a rebuilt row is a new component.
				if (!collapseRequested) {
					collapseRequested = true;
					setTimeout(() => {
						if (!enabled) refresh();
					}, 0);
				}
				return [];
			},
			invalidate() {},
		};
	});

	// --- "Took 1.2s" rows -------------------------------------------------------------------------

	const toolEndedAt = new Map<string, number>();

	class TookStamp implements Component {
		inner: Component;
		toolCallId: string;
		dim: (text: string) => string;
		private cache?: { lines: readonly string[]; width: number; stamp: string; out: readonly string[] };

		constructor(inner: Component, toolCallId: string, dim: (text: string) => string) {
			this.inner = inner;
			this.toolCallId = toolCallId;
			this.dim = dim;
		}

		render(width: number): readonly string[] {
			const lines = this.inner.render(width);
			const at = enabled ? toolEndedAt.get(this.toolCallId) : undefined;
			if (at === undefined) return lines;
			const stamp = formatMinute(at);
			const cache = this.cache;
			if (cache && cache.lines === lines && cache.width === width && cache.stamp === stamp) return cache.out;
			let out = lines;
			for (let i = lines.length - 1; i >= 0; i--) {
				if (!/^\s*Took \S/.test(lines[i].replace(ANSI, ""))) continue;
				const joined = rightAlign(lines[i].replace(/\s+$/, ""), this.dim(stamp), width);
				if (joined) {
					const copy = [...lines];
					copy[i] = joined;
					out = copy;
				}
				break;
			}
			this.cache = { lines, width, stamp, out };
			return out;
		}

		invalidate() {
			this.cache = undefined;
			this.inner.invalidate?.();
		}
	}

	pi.registerToolRenderer((_toolName, next) => {
		const base = next();
		const renderResult = base?.renderResult;
		if (!base || !renderResult) return base;
		return {
			...base,
			renderResult(result, options, theme, context) {
				const last = context.lastComponent instanceof TookStamp ? context.lastComponent : undefined;
				const inner = renderResult(result, options, theme, {
					...context,
					lastComponent: last ? last.inner : context.lastComponent,
				});
				const wrapper = last ?? new TookStamp(inner, context.toolCallId, (text) => theme.fg("dim", text));
				wrapper.inner = inner;
				return wrapper;
			},
		};
	});

	pi.on("tool_execution_end", async (event) => {
		toolEndedAt.set(event.toolCallId, Date.now());
	});

	// --- Session wiring ---------------------------------------------------------------------------

	function loadToolTimes(ctx: ExtensionContext) {
		toolEndedAt.clear();
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
			toolEndedAt.set(entry.message.toolCallId, entry.message.timestamp);
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		loadToolTimes(ctx);
		if (ctx.mode !== "tui") return;
		// A widget factory is the one place Pi hands an extension the TUI, which the toggle needs to
		// redraw the transcript. The widget itself is removed again right away.
		ctx.ui.setWidget(
			WIDGET_KEY,
			(ui) => {
				tui = ui;
				return { render: () => [], invalidate() {} };
			},
			{ placement: "belowEditor" },
		);
		ctx.ui.setWidget(WIDGET_KEY, undefined);
		tui?.requestRender();
	});

	// Pi persists a message after its message_end handlers return, so an entry appended there would
	// land before the prompt when the session is restored. Hold it until the next event.
	let promptAt: number | undefined;
	const flushPrompt = () => {
		if (promptAt === undefined) return;
		pi.appendEntry(ENTRY_TYPE, { at: promptAt });
		promptAt = undefined;
	};

	pi.on("message_end", async (event) => {
		if (event.message.role === "user") promptAt = Date.now();
	});
	pi.on("context", async () => flushPrompt());
	pi.on("message_start", async (event) => {
		if (event.message.role !== "user") flushPrompt();
	});
	pi.on("agent_end", async () => flushPrompt());

	pi.on("agent_settled", async () => {
		pi.appendEntry(ENTRY_TYPE, { at: Date.now() });
	});

	pi.registerCommand("show-timestamp", {
		description: "Show or hide transcript timestamps: /show-timestamp on|off",
		getArgumentCompletions: (prefix: string) => {
			// No popup once the argument is complete, so Enter runs the command instead of accepting a completion.
			const items = ["on", "off"]
				.filter((v) => v.startsWith(prefix) && v !== prefix)
				.map((v) => ({ value: v, label: v }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg !== "on" && arg !== "off") {
				ctx.ui.notify(`Timestamps are ${enabled ? "on" : "off"}. Usage: /show-timestamp on|off`, "info");
				return;
			}
			enabled = arg === "on";
			try {
				writeFileSync(settingsPath, `${JSON.stringify({ enabled })}\n`);
			} catch (error) {
				ctx.ui.notify(`Could not save ${settingsPath}: ${error instanceof Error ? error.message : error}`, "warning");
			}
			refresh();
		},
	});
}
