import assert from "node:assert/strict";
import test from "node:test";
import { initTheme, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import hcNote from "../src/index.ts";

initTheme("dark");
let transform: import("@earendil-works/pi-coding-agent").MarkdownTransformer;
hcNote({
	on() {},
	registerMarkdownTransformer(fn) {
		transform = fn;
	},
});
const exit = `<hc>t1gb ts-2093-brevo-wait exited (exit 0). Last lines:
waiting: jigentec/brevo-send-template#25 head=c9c16d5
checks finished
codex review completed
CLEAN head=c9c16d5
Read: hc read t1gb</hc>`;
const view = (text) => new UserMessageComponent(text, undefined, 1, [transform]);
const render = (message, width = 110) => stripTerminalSequences(message.render(width).join("\n")).trim();

test("click toggles just this exit, even for identical live messages", () => {
	const message = view(exit);
	const summary = "⇠ hc t1gb ts-2093-brevo-wait CLEAN ▸ checks finished, codex review completed head=c9c16d5";
	assert.equal(render(message), summary);
	const click = () => message.handleMouse({ type: "click", button: "left", x: 4, y: 1, width: 110, height: 3 });
	click();
	assert.match(render(message), /CLEAN head=c9c16d5\s+Read: hc read t1gb/);
	assert.equal(render(view(exit)), summary);
	click();
	assert.equal(render(message), summary);
	assert.match(render(message, 70), /CLEAN ▸ .*… head=c9c16d5$/);
	assert.match(render(message, 42), /…$/);
	message.setExpanded(true);
	assert.match(render(message), /waiting: jigentec/);
});

test("exit 10 highlights the final NEEDS_FIX result instead of progress", () => {
	const result = "NEEDS_FIX head=709b6be ci_fail=0 unresolved_threads=1";
	const text = exit.replace("exit 0", "exit 10").replace("CLEAN head=c9c16d5", result);
	const message = view(text);
	assert.equal(render(message), "⇠ hc t1gb ts-2093-brevo-wait NEEDS_FIX ▸ head=709b6be ci_fail=0 unresolved_threads=1");
	message.setExpanded(true);
	assert.match(render(message), /exit 10[\s\S]*checks finished/);
	assert.match(render(view(text.replace(result, `${result}\nUnexpected error`))), /checks finished/);
});

test("other failures and embedded examples keep the full log", () => {
	for (const text of [exit.replace("exit 0", "exit 1"), `Example:\n${exit}`, `${exit}\n${exit}`]) {
		assert.match(render(view(text)), /CLEAN head=c9c16d5/);
	}
});
