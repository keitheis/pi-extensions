/**
 * pi-hc-note: shows `<hc>…</hc>` notes (reports and alerts sent by hc terminals, with or without `from="…"`) as a readable block.
 *
 * Display only: the session and the text sent to the LLM keep the original tags.
 */

import {
	type ExtensionAPI,
	type ExtensionUIContext,
	type Theme,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const HC_NOTE = /<hc(?: from="([^"]*)")?>([\s\S]*?)<\/hc>/g;
const REPORT_PATH = /\s*\bFull report:\s*(\S+)/i;
const SEE_COMMAND = /\s*\bSee:\s*(\S[^\n]*?)\s*$/;
const OPEN_DECISION = /\s*\b((?:\w+ )?undecided:)/i;

function formatSender(from: string | undefined, theme?: Theme): string {
	if (!from) return "";
	if (!theme) return ` · ${from}`;
	const [, address, name] = from.match(/^(\S+)\s+(.+)$/) ?? [from, from, ""];
	if (!name) return theme.fg("dim", ` · ${address}`);
	const [, base, parent = ""] = name.match(/^(.+?)(-t\d[0-9a-z]*)?$/) ?? [name, name];
	return `${theme.fg("dim", ` · ${address}`)} ${theme.fg("accent", base)}${parent && theme.fg("dim", parent)}`;
}

function formatHcNotes(markdown: string, theme?: Theme): string {
	return markdown.replace(HC_NOTE, (_note, from: string | undefined, body: string) => {
		const text = body
			.trim()
			.replace(REPORT_PATH, "\n\n**Report:** `$1`")
			.replace(SEE_COMMAND, "\n\n**See:** `$1`")
			.replace(OPEN_DECISION, "\n\n**⚠ $1**");
		const label = theme?.fg("accent", "⇠ hc") ?? "⇠ hc";
		return `**${label}**${formatSender(from, theme)}\n\n${text}\n\n`;
	});
}

const EXIT =
	/^<hc>\s*(t[0-9a-z]+) ([\w-]+) exited \(exit (0|10)\)\. Last lines:\r?\n([\s\S]*?)\r?\nRead: hc read \1\s*<\/hc>$/;
const PATCH = Symbol.for("@keitheis/pi-hc-note:fold");

type Fold = { expanded: boolean };
type Message = Component & {
	text: string;
	children: Component[];
	rebuild(): void;
	setExpanded?(expanded: boolean): void;
	[PATCH]?: { current?: Fold };
};

// Live Markdown transforms have no message ID. Bind the fold to the component,
// including when Pi rebuilds its Markdown child after a padding change.
function installFolds() {
	const proto = UserMessageComponent.prototype as unknown as Message;
	if (proto[PATCH]) return proto[PATCH];
	const scope: { current?: Fold } = {};
	const rebuild = proto.rebuild;
	if (typeof rebuild !== "function") return scope;
	proto[PATCH] = scope;
	const folds = new WeakMap<Message, Fold>();
	proto.rebuild = function () {
		rebuild.call(this);
		const child = this.children[0];
		if (!child || !this.text?.trim().startsWith("<hc>") || !exitMatch(this.text)) return;
		const fold = folds.get(this) ?? { expanded: false };
		if (!folds.has(this)) {
			folds.set(this, fold);
			this.setExpanded = (expanded) => {
				fold.expanded = expanded;
				this.invalidate();
			};
			const mouse = this.handleMouse;
			this.handleMouse = (event) => {
				const result = mouse?.call(this, event);
				if (result?.handled || event.type !== "click" || event.button !== "left") return result;
				this.setExpanded?.(!fold.expanded);
				return { handled: true, render: true };
			};
		}
		const render = child.render;
		child.render = function (width) {
			const previous = scope.current;
			scope.current = fold;
			try {
				return render.call(this, width);
			} finally {
				scope.current = previous;
			}
		};
	};
	return scope;
}

function exitMatch(markdown: string) {
	const match = EXIT.exec(markdown.trim());
	if (!match) return;
	const [note, address, name, code, log] = match;
	if (log.includes("</hc>")) return;
	const failure =
		code === "10" && log.trimEnd().match(/(?:^|\n)NEEDS_FIX (head=[\da-f]+) (ci_fail=\d+) (unresolved_threads=\d+)$/);
	if (code === "10" && !failure) return;
	return { note, address, name, log, failure };
}

function formatExit(match: NonNullable<ReturnType<typeof exitMatch>>, expanded: boolean, width: number, theme?: Theme) {
	const { note, address, name, log, failure } = match;
	const label = theme?.fg("accent", "⇠ hc") ?? "⇠ hc";
	const header = `${theme?.bold(label) ?? label} ${theme?.fg("dim", address) ?? address} ${theme?.fg("accent", name) ?? name}`;
	if (expanded) return `${header} ▾\n\n${note.slice(4, -5).trim()}`;
	const prefix = (result?: string) => `${header}${result ? ` ${result}` : ""} ▸ `;
	if (failure) {
		const [, head, ci, threads] = failure;
		const count = (field: string) => theme?.fg(field.endsWith("=0") ? "dim" : "error", field) ?? field;
		const result = theme?.fg("error", "NEEDS_FIX") ?? "NEEDS_FIX";
		return truncateToWidth(
			`${prefix(result)}${theme?.fg("dim", head) ?? head} ${count(ci)} ${count(threads)}`,
			width,
			"…",
		);
	}
	const lines = log
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const head = lines.at(-1)?.match(/^CLEAN (head=[\da-f]+)$/)?.[1];
	if (head) lines.pop();
	const status = lines.filter((line) => !/^waiting: .* head=[\da-f]+$/.test(line)).join(", ");
	if (!head) return truncateToWidth(prefix() + (status || lines.at(-1) || "exit 0"), width, "…");

	const cleanPrefix = prefix(theme?.fg("success", "CLEAN") ?? "CLEAN");
	const commit = theme?.fg("dim", head) ?? head;
	const room = width - visibleWidth(cleanPrefix) - visibleWidth(commit) - 1;
	const progress = status && room > 0 ? `${truncateToWidth(status, room, "…")} ` : "";
	return truncateToWidth(cleanPrefix + progress + commit, width, "…");
}

export default function (pi: ExtensionAPI) {
	const scope = installFolds();
	let ui: ExtensionUIContext | undefined;
	pi.on("session_start", (_event, ctx) => {
		ui = ctx.ui;
	});
	pi.registerMarkdownTransformer(
		(markdown, { availableWidth }) => {
			const fold = scope.current;
			const exit = fold && exitMatch(markdown);
			return exit
				? formatExit(exit, fold.expanded, availableWidth, ui?.theme)
				: formatHcNotes(markdown, ui?.theme).trimEnd();
		},
		{
			messageTypes: ["user"],
		},
	);
}
