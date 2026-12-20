/**
 * pi-hc-note: shows `<hc>…</hc>` notes (reports and alerts sent by hc terminals, with or without `from="…"`) as a readable block.
 *
 * Display only: the session and the text sent to the LLM keep the original tags.
 */

import type { ExtensionAPI, ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";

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

export default function (pi: ExtensionAPI) {
	let ui: ExtensionUIContext | undefined;
	pi.on("session_start", (_event, ctx) => {
		ui = ctx.ui;
	});
	pi.registerMarkdownTransformer((markdown) => formatHcNotes(markdown, ui?.theme).trimEnd(), {
		messageTypes: ["user"],
	});
}
