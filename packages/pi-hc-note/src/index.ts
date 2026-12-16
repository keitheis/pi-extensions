/**
 * pi-hc-note: shows `<hc>…</hc>` notes (reports and alerts sent by hc terminals, with or without `from="…"`) as a readable block.
 *
 * Display only: the session and the text sent to the LLM keep the original tags.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HC_NOTE = /<hc(?: from="([^"]*)")?>([\s\S]*?)<\/hc>/g;
const REPORT_PATH = /\s*\bFull report:\s*(\S+)/i;
const SEE_COMMAND = /\s*\bSee:\s*(\S[^\n]*?)\s*$/;
const OPEN_DECISION = /\s*\b((?:\w+ )?undecided:)/i;

function formatHcNotes(markdown: string): string {
	return markdown.replace(HC_NOTE, (_note, from: string | undefined, body: string) => {
		const text = body
			.trim()
			.replace(REPORT_PATH, "\n\n**Report:** `$1`")
			.replace(SEE_COMMAND, "\n\n**See:** `$1`")
			.replace(OPEN_DECISION, "\n\n**⚠ $1**");
		return `**⇠ hc${from ? ` · ${from}` : ""}**\n\n${text}\n\n`;
	});
}

export default function (pi: ExtensionAPI) {
	pi.registerMarkdownTransformer((markdown) => formatHcNotes(markdown).trimEnd(), { messageTypes: ["user"] });
}
