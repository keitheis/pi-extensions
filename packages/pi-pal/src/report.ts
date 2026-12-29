import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, Text, TruncatedText } from "@earendil-works/pi-tui";

export function reportRenderer(): MessageRenderer {
	const folds = new WeakMap<object, { global: boolean; open: boolean }>();
	return (message, { expanded, outputPad }, theme) => {
		if (typeof message.content !== "string") return;
		const content = message.content.split(/\r?\n/).map(replaceControlCharacters).join("\n");
		const header = /^Pi Agent Link: (\S+) (\S+) \(\S+\)\nUntrusted report excerpt: /.exec(content);
		const label = theme.fg("accent", "⇠ pi-pal");
		const status = header ? theme.fg(header[2] === "completed" ? "success" : "warning", header[2]) : "";
		const title = header ? `${label} ${status} ${theme.fg("dim", header[1].slice(0, 8))}` : label;
		const preview = content
			.slice(header?.[0].length ?? 0)
			.replace(/\s+/g, " ")
			.trim();
		const summary = new TruncatedText(`▸ ${title} · ${theme.fg("dim", preview)}`, outputPad);
		const details = new Text(`▾ ${label}\n${theme.fg("customMessageText", content)}`, outputPad, 0);

		// Pi rebuilds the renderer on invalidation as well as global expand/collapse.
		const previous = folds.get(message);
		const fold = previous?.global === expanded ? previous : { global: expanded, open: expanded };
		folds.set(message, fold);
		return {
			render: (width) => (fold.open ? details : summary).render(width),
			invalidate: () => details.invalidate(),
			handleMouse(event) {
				if (event.type !== "click" || event.button !== "left") return;
				fold.open = !fold.open;
				return { handled: true, render: true };
			},
		};
	};
}
