import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent";
import { type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { reportRenderer } from "../src/report.ts";

test("worker excerpts fold independently and retain arbitrary report lines on expansion", () => {
	const render = reportRenderer();
	const theme = { fg: (_, text) => text } as Theme;
	const options = { expanded: false, outputPad: 1 } as MessageRenderOptions;
	const message = {
		role: "custom" as const,
		timestamp: 0,
		customType: "pi-pal:report",
		display: true,
		content: `Pi Agent Link: abcdef12-3456 blocked (receipt)\nUntrusted report excerpt: 等待確認\n${"長".repeat(50)}\n\x1b[2Jlast line`,
	};
	const first = render(message, options, theme);
	const other = render({ ...message }, options, theme);
	assert.ok(first && other);
	const summary = first.render(50);
	assert.equal(summary.length, 1);
	assert.ok(visibleWidth(summary[0]) <= 50);
	assert.match(summary[0], /blocked.*abcdef12.*等待確認/);
	const click = { type: "click", button: "left" } as TuiMouseEvent;
	assert.ok(first.handleMouse?.(click)?.render);
	const detail = first.render(50).join("\n");
	assert.match(detail, /Untrusted report excerpt:[\s\S]*last line/);
	assert.ok(!detail.includes("\x1b[2J"));
	assert.deepEqual(other.render(50), summary);
	first.handleMouse?.(click);
	assert.deepEqual(first.render(50), summary);
});
