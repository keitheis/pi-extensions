import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	ExtensionUIContext,
	KeybindingsManager,
	TerminalInputHandler,
	Theme,
} from "@earendil-works/pi-coding-agent";
import { type Component, getKeybindings, type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { askQuestions } from "../src/screen.ts";

function openQuestionnaire(signal?: AbortSignal, multiSelect = false, recommendPath = false, recommendText = false) {
	const terminal = { rows: 32 };
	const tui = { terminal, requestRender() {}, hasOverlay: () => false } as TUI;
	const theme = { fg: (_color: string, text: string) => text } as Theme;
	let input: TerminalInputHandler | undefined;
	let widget: Component | undefined;
	let draft = "unsent prompt";
	const ui = {
		getEditorText: () => draft,
		setEditorText(text: string) {
			draft = text;
		},
		onTerminalInput(handler: TerminalInputHandler) {
			input = handler;
			return () => {
				input = undefined;
			};
		},
		setWidget(_key: string, factory?: () => Component) {
			widget = factory?.();
		},
		async custom<T>(factory: Parameters<ExtensionUIContext["custom"]>[0]) {
			const { resolve, promise } = Promise.withResolvers<T>();
			const component = await factory(
				tui,
				theme,
				getKeybindings() as KeybindingsManager,
				resolve as (value: unknown) => void,
			);
			return promise.finally(() => component.dispose?.());
		},
	} as ExtensionUIContext;
	const result = askQuestions(
		ui,
		[
			{
				id: "format",
				multiSelect,
				prompt: "選擇格式？",
				options: [
					{ value: "md", label: "Markdown" },
					{ value: "txt", label: "純文字", recommended: recommendText },
				],
			},
			{
				id: "path",
				prompt: "Where?",
				required: true,
				options: recommendPath
					? [
							{ value: "docs", label: "docs/" },
							{ value: "notes", label: "notes/", recommended: true },
						]
					: [{ value: "docs", label: "docs/" }],
			},
		],
		signal,
		["依你建議"],
	);
	function press(...keys: string[]) {
		for (const key of keys) assert.ok(input?.(key)?.consume, `Leaked key to Pi: ${JSON.stringify(key)}`);
	}
	return {
		ui,
		press,
		result,
		render(width = 80, rows = 32) {
			terminal.rows = rows;
			return widget?.render(width) ?? [];
		},
		passThrough: (key: string) => input?.(key),
	};
}

test("empty Enter checks recommendations and jumps to the first option without a recommendation", async () => {
	const { press, render, result } = openQuestionnaire(undefined, false, false, true);
	press("\r");
	const lines = render();
	assert.ok(lines.some((line) => line.includes("✓ 1.2 純文字")));
	assert.ok(lines.some((line) => line.includes(">  2.1 docs/")));
	press("\x1b");
	assert.equal(await result, null);
});

test("when every question has recommendations, Enter scrolls to the last pick and a second Enter submits", async () => {
	const { press, render, result } = openQuestionnaire(undefined, false, true, true);
	press("\r");
	const lines = render(80, 16);
	assert.ok(lines.some((line) => line.includes("Enter again to submit")));
	assert.ok(lines.some((line) => line.includes("✓ 2.2 notes/")));
	press("\r");
	assert.deepEqual(
		(await result)?.answers.map((answer) => answer.value),
		["txt", "notes"],
	);
});

test("empty Enter without recommendations focuses the first option and vertical movement wraps across headings and answers", async () => {
	const { press, render, result } = openQuestionnaire();
	for (const [key, row] of [
		["\r", " 1.1 Markdown"],
		["k", "1. 選擇格式"],
		["\x1b[A", " 2.2 Other"],
		["\x1b[B", "1. 選擇格式"],
		["j", " 1.1 Markdown"],
		["s", " 1.2 純文字"],
		["\x1b[B", " 1.3 Other"],
		["j", "2. [!] Where"],
		["w", " 1.3 Other"],
		["k", " 1.2 純文字"],
	]) {
		press(key);
		assert.ok(
			render().some((line) => line.includes(`> ${row}`)),
			row,
		);
	}
	press("\x1b");
	assert.equal(await result, null);
});

test("Tab visits headings then the editor and horizontal shortcuts cycle questions", async () => {
	const { press, render, result } = openQuestionnaire();
	for (const [i, key] of ["\t", "h", "l", "a", "d", "\x1b[D", "\x1b[C", "\t"].entries()) {
		press(key);
		const focused = render().some((line) => line.includes(`> ${(i % 2) + 1}. `));
		assert.ok(focused, JSON.stringify(key));
	}
	press("\t");
	assert.ok(render().some((line) => line.includes("Reply in Pi")));
	press("\x1b[Z", "\r", "\r", "\r");
	assert.equal((await result)?.answers[1].value, "docs");
});

test("Other appends to the native draft without duplicating it", async () => {
	const { ui, press, result, render, passThrough } = openQuestionnaire();
	assert.equal(ui.getEditorText(), "");
	for (const key of [" ", ..."hjklwasd", "依你建議", "\x1b[A", "\x1b[200~text\x1b[201~"])
		assert.equal(passThrough(key), undefined);
	ui.setEditorText("1.1");
	press("\t", "j", "j", "\r");
	assert.ok(render().some((line) => line.includes("✓ 1.2 純文字")));
	press("j", "\r");
	assert.equal(ui.getEditorText(), "1.1\n2: ");
	assert.ok(!render().some((line) => line.includes("Enter again to submit")));
	ui.setEditorText("1.1\n2 notes/");
	press("\t", "\t", "j", "j", "\r");
	assert.equal(ui.getEditorText(), "1.1\n2 notes/");
	press("\r");
	assert.deepEqual(
		(await result)?.answers.map((a) => a.value),
		["md", "notes/"],
	);
	assert.equal(ui.getEditorText(), "unsent prompt");
	assert.equal(passThrough("\t"), undefined);
	assert.equal(render().length, 0);
});

test("the framed widget keeps required errors visible and never sends invalid replies to Pi", async () => {
	const { ui, press, render, result } = openQuestionnaire();
	assert.ok(render().some((line) => line.includes("agree / 依你建議")));
	const freeReply = "先不要決定格式";
	ui.setEditorText(freeReply);
	press("\r");
	for (const width of [80, 24]) {
		const lines = render(width);
		assert.ok(lines.length < 32);
		assert.ok(lines.every((line) => visibleWidth(line) === width));
		assert.match(lines[0], /^╭.*╮$/u);
		assert.match(lines.at(-1) ?? "", /^╰.*╯$/u);
		assert.ok(lines.slice(1, -1).every((line) => /^│.*│$/u.test(line)));
		assert.ok(lines.some((line) => line.includes("Required")));
		assert.ok(lines.some((line) => line.includes(">  2.1")));
	}
	press("\r", "\r");
	const submission = await result;
	assert.equal(submission?.freeReply, freeReply);
	assert.deepEqual(
		submission?.answers.map(({ id, value }) => [id, value]),
		[["path", "docs"]],
	);
});

test("Enter jumps to an unanswered required question and prechecks its recommendation for review", async () => {
	const { ui, press, render, result } = openQuestionnaire(undefined, false, true);
	ui.setEditorText("agree");
	press("\r");
	assert.ok(render().some((line) => line.includes("Required")));
	assert.ok(render().some((line) => line.includes(">✓ 2.2 notes/")));
	press("\r");
	assert.ok(render().some((line) => line.includes("Reply in Pi")));
	ui.setEditorText("1.1");
	press("\r");
	assert.equal((await result)?.answers[1].value, "notes");
});

test("Space unchecks a required answer without leaving the question", async () => {
	const { ui, press, render, result } = openQuestionnaire();
	ui.setEditorText("agree");
	press("\t", "\x1b[C", "\r", " ");
	assert.ok(render().some((line) => line.includes(">✓ 2.1")));
	press(" ");
	assert.ok(render().some((line) => line.includes(">  2.1")));
	press("\t", "\r");
	assert.ok(render().some((line) => line.includes("Required")));
	press("\r", "\r");
	assert.equal((await result)?.answers[1].value, "docs");
});

for (const multi of [false, true]) {
	test(`Enter on a checked ${multi ? "multi" : "single"} option returns to the editor without advancing`, async () => {
		const { press, render, result } = openQuestionnaire(undefined, multi, true);
		press("\r", " ");
		if (multi) press("j", " ");
		press("\r");
		assert.ok(render().some((line) => line.includes("Enter again to submit")));
		press("\r");
		assert.deepEqual(
			(await result)?.answers.map(({ value }) => value),
			multi ? ["md", "txt", "notes"] : ["md", "notes"],
		);
	});
}

test("Space toggles individual multi picks and Enter advances without toggling", async () => {
	const { press, result, render } = openQuestionnaire(undefined, true);
	assert.ok(render().some((line) => line.includes("[multi]")));
	press("\t", "\r", " ", "j", " ", "k", " ");
	assert.ok(!render().some((line) => line.includes("✓ 1.1")));
	press("\r", "\r", "\r");
	const values = (await result)?.answers.map(({ value }) => value);
	assert.deepEqual(values, ["txt", "docs"]);
});

for (const exit of ["escape", "abort"]) {
	test(`${exit} restores Pi's draft and key handling`, async () => {
		const controller = new AbortController();
		const { ui, press, result, passThrough } = openQuestionnaire(controller.signal);
		ui.setEditorText("unfinished");
		if (exit === "abort") controller.abort();
		else press("\x1b", "\x1b");
		assert.equal(await result, null);
		assert.equal(ui.getEditorText(), "unsent prompt");
		assert.equal(passThrough("\r"), undefined);
	});
}
