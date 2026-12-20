import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
	decodePrintableKey,
	isKeyRelease,
	Key,
	matchesKey,
	type TUI,
	truncateToWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
	type Answer,
	createAgreement,
	optionAnswer,
	parseNumberedCustom,
	type Question,
	resolveAnswers,
	type Submission,
} from "./answers.ts";

const widgetKey = "pi-ask-once";

function prepareOther(draft: string, number: number, otherIndex: number): string {
	const lines = draft.split("\n");
	const existing = lines.findIndex((line) => {
		const custom = parseNumberedCustom(line);
		return custom?.number === number && (custom.other === undefined || custom.other === otherIndex);
	});
	const line = existing < 0 ? `${number}: ` : lines.splice(existing, 1)[0];
	const remaining = lines.join("\n");
	return remaining ? `${remaining}\n${line}` : line;
}

export async function askQuestions(
	ui: ExtensionUIContext,
	questions: Question[],
	signal?: AbortSignal,
	agreementPhrases?: string[],
) {
	if (signal?.aborted) return null;
	return ui.custom<Submission | null>(
		(tui, theme, keys, done) => mountQuestionnaire(ui, tui, theme, keys, questions, done, signal, agreementPhrases),
		{
			// Keep Pi's waiting-for-input status without replacing or focusing over the native editor.
			overlay: true,
			overlayOptions: { nonCapturing: true, visible: () => false },
			blocked: { kind: "question", message: "Waiting for questionnaire answers" },
		},
	);
}

function mountQuestionnaire(
	ui: ExtensionUIContext,
	tui: TUI,
	theme: Theme,
	keys: KeybindingsManager,
	questions: Question[],
	done: (submission: Submission | null) => void,
	signal?: AbortSignal,
	agreementPhrases?: string[],
) {
	const agreement = createAgreement(agreementPhrases);
	const selected = new Map<string, Answer[]>();
	const prechecked = new Set<string>();
	let picking = false;
	let current = 0;
	const heading = -1;
	let option = heading;
	let error = "";
	let scroll = 0;
	let pageSize = 1;
	let followFocus = true;

	function focusQuestion(index: number) {
		picking = true;
		current = (index + questions.length) % questions.length;
		option = heading;
		followFocus = true;
	}

	function focusAnswer(index: number) {
		focusQuestion(index);
		option = (selected.get(questions[current].id)?.[0]?.index ?? 1) - 1;
	}

	function recommendations(question: Question) {
		return question.options.flatMap((item, i) => (item.recommended ? [optionAnswer(question, i)] : []));
	}

	function lastOption() {
		const question = questions[current];
		return question.options.length - (question.allowOther === false ? 1 : 0);
	}

	function advance() {
		if (current + 1 < questions.length) focusAnswer(current + 1);
		else picking = false;
	}

	function handleInput(data: string) {
		if (isKeyRelease(data) || tui.hasOverlay()) return;
		const question = questions[current];
		const printable = decodePrintableKey(data) ?? data;
		const left = matchesKey(data, Key.left) || printable === "h" || printable === "a";
		const right = matchesKey(data, Key.right) || printable === "l" || printable === "d";
		const up = keys.matches(data, "tui.select.up") || printable === "k" || printable === "w";
		const down = keys.matches(data, "tui.select.down") || printable === "j" || printable === "s";
		const pageUp = matchesKey(data, Key.pageUp) || matchesKey(data, Key.ctrl("pageUp"));
		const pageDown = matchesKey(data, Key.pageDown) || matchesKey(data, Key.ctrl("pageDown"));
		error = "";
		if (matchesKey(data, Key.tab)) {
			if (picking && current === questions.length - 1) picking = false;
			else focusQuestion(picking ? current + 1 : 0);
		} else if (matchesKey(data, Key.shift("tab"))) {
			if (picking && current === 0) picking = false;
			else focusQuestion(picking ? current - 1 : questions.length - 1);
		} else if (matchesKey(data, Key.escape) || keys.matches(data, "app.interrupt")) {
			if (picking) done(null);
			else picking = true;
		} else if (matchesKey(data, Key.ctrl("c"))) {
			if (picking) done(null);
			else ui.setEditorText("");
		} else if (pageUp || pageDown) {
			followFocus = false;
			scroll += pageUp ? -pageSize : pageSize;
		} else if (keys.matches(data, "app.message.followUp") || keys.matches(data, "app.message.dequeue")) {
			error = "Finish or cancel the questionnaire before using the message queue.";
		} else if (keys.matches(data, "app.model.select")) {
			error = "Finish or cancel the questionnaire before opening the model picker.";
		} else if (!picking) {
			if (!keys.matches(data, "tui.input.submit")) return;
			const draft = ui.getEditorText();
			if (!draft.trim() && !selected.size) {
				for (const item of questions) {
					const picks = recommendations(item);
					if (!picks.length) continue;
					selected.set(item.id, picks);
					if (!item.multiSelect) prechecked.add(item.id);
				}
				const unanswered = questions.findIndex((item) => !selected.has(item.id));
				if (unanswered !== -1) focusAnswer(unanswered);
				else {
					focusQuestion(questions.length - 1);
					option = questions[current].options.findLastIndex((item) => item.recommended);
					picking = false;
				}
				tui.requestRender();
				return { consume: true };
			}
			const result = resolveAnswers(questions, selected, draft, agreement);
			if ("error" in result) {
				error = result.error;
				if (result.missingRequired !== undefined) {
					const index = result.missingRequired - 1;
					const missing = questions[index];
					const picks = recommendations(missing);
					if (picks.length) {
						selected.set(missing.id, picks);
						if (!missing.multiSelect) prechecked.add(missing.id);
						error += " Enter: keep · Space: toggle";
					}
					focusAnswer(index);
				}
			} else done(result);
		} else if (left || right) {
			focusQuestion(current + (left ? -1 : 1));
		} else if (up || down) {
			if (up && option === heading) {
				focusQuestion(current - 1);
				option = lastOption();
			} else if (down && option === lastOption()) focusQuestion(current + 1);
			else option += up ? -1 : 1;
			followFocus = true;
		} else if (matchesKey(data, Key.space) || keys.matches(data, "tui.select.confirm")) {
			const toggleOnly = matchesKey(data, Key.space);
			if (option === heading) focusAnswer(current);
			else if (option === question.options.length) {
				if (toggleOnly) error = "Press Enter to write an Other answer.";
				else {
					ui.setEditorText(prepareOther(ui.getEditorText(), current + 1, option + 1));
					picking = false;
				}
			} else if (question.multiSelect && !toggleOnly) {
				advance();
			} else {
				const picks = selected.get(question.id) ?? [];
				const checked = picks.findIndex((answer) => answer.index === option + 1);
				const wasPrechecked = prechecked.delete(question.id);
				if (checked !== -1) {
					if (wasPrechecked && !toggleOnly) advance();
					else {
						picks.splice(checked, 1);
						if (!picks.length) selected.delete(question.id);
					}
				} else {
					const answer = optionAnswer(question, option);
					selected.set(question.id, question.multiSelect ? [...picks, answer] : [answer]);
					if (!toggleOnly) advance();
				}
			}
		} else if (/^[^\p{Cc}]/u.test(printable) || data.startsWith("\x1b[200~")) {
			picking = false;
			if (printable !== "i") {
				tui.requestRender();
				return;
			}
		} else if (keys.matches(data, "tui.input.submit")) {
			error = "Press i to return to the editor and submit.";
		} else return;
		tui.requestRender();
		return { consume: true };
	}

	function render(outerWidth: number) {
		const height = Math.max(1, tui.terminal.rows - Math.max(8, Math.ceil(tui.terminal.rows * 0.4)));
		const framed = outerWidth >= 8 && height >= 6;
		const width = Math.max(1, outerWidth - (framed ? 4 : 0));
		const rows = height - (framed ? 2 : 0);
		const list: string[] = [];
		const wrapped = (text: string) => wrapTextWithAnsi(text, width);
		let anchor: { start: number; end: number } | undefined;

		for (const [q, question] of questions.entries()) {
			if (q > 0) list.push("");
			const start = list.length;
			const picks = selected.get(question.id);
			const onHeading = picking && q === current && option === heading;
			if (onHeading) anchor = { start, end: start };
			const headingColor = picking && q === current ? "accent" : "text";
			const required = question.required ? `${theme.fg("warning", "[!]")} ` : "";
			const multi = question.multiSelect ? "[multi] " : "";
			list.push(
				...wrapped(
					theme.fg(headingColor, `${onHeading ? "> " : ""}${q + 1}. `) +
						required +
						theme.fg(headingColor, `${multi}${stripVTControlCharacters(question.prompt)}`),
				),
			);
			const choices = question.options.map((o) => ({
				label: stripVTControlCharacters(o.label) + (o.recommended ? " (recommended)" : ""),
				description: o.description,
			}));
			if (question.allowOther !== false) {
				choices.push({
					label:
						questions.length === 1 && !question.required ? "Other (type your answer)" : `Other (reply ${q + 1}: …)`,
					description: undefined,
				});
			}
			for (const [i, choice] of choices.entries()) {
				const atCursor = q === current && i === option;
				const active = picking && atCursor;
				const checked = picks?.some((answer) => answer.index === i + 1);
				const cursorRow = list.length;
				const prefix = `${active ? ">" : " "}${checked ? "✓" : " "}`;
				list.push(
					...wrapped(
						theme.fg(active ? "accent" : checked ? "success" : "text", `${prefix} ${q + 1}.${i + 1} ${choice.label}`),
					),
				);
				if (choice.description)
					list.push(...wrapped(theme.fg("muted", `     ${stripVTControlCharacters(choice.description)}`)));
				if (atCursor) anchor = { start, end: cursorRow };
			}
		}

		const title = picking ? `Question ${current + 1}/${questions.length}` : "Reply in Pi ↓";
		const header = wrapped(theme.fg("accent", title)).slice(0, 1);
		const activeQuestion = questions[current];
		const keepPrechecked =
			prechecked.has(activeQuestion.id) && selected.get(activeQuestion.id)?.[0]?.index === option + 1;
		const action =
			option === heading
				? "Enter: options"
				: activeQuestion.multiSelect || keepPrechecked
					? "Space: toggle · Enter: next"
					: "Enter: pick/unpick · Space: toggle in place";
		const replyHint =
			questions.length === 1
				? questions[0].allowOther === false
					? "1.1"
					: questions[0].required
						? "1.1 or 1: text for [!]"
						: "1.1 or type your answer"
				: "1.1 · 2: text · free reply";
		const help = picking
			? `${action} · ↑↓/kj/ws: move · Tab/←→/hl/ad: question · i: reply · Esc: cancel`
			: `Tab: pick · Enter: start/submit · ${agreement.hint} · ${replyHint} · Shift+Enter: newline`;
		const footer = wrapped(theme.fg(error ? "warning" : "dim", error || help)).slice(
			0,
			Math.max(1, Math.floor(rows / 4)),
		);
		const available = Math.max(0, rows - header.length - footer.length);
		const scrolling = list.length > available;
		pageSize = Math.max(1, available - Number(scrolling));
		if (followFocus && anchor) {
			if (anchor.start < scroll) scroll = anchor.start;
			if (anchor.end >= scroll + pageSize) scroll = anchor.end - pageSize + 1;
		}
		scroll = Math.max(0, Math.min(scroll, list.length - pageSize));
		const visible = list.slice(scroll, scroll + pageSize);
		if (scrolling)
			visible.push(
				wrapped(theme.fg("dim", `${scroll + 1}–${scroll + visible.length}/${list.length} · Ctrl+PgUp/PgDn`))[0],
			);
		const content = [...header, ...visible.slice(0, available), ...footer].slice(-rows);
		if (!framed) return content.map((line) => truncateToWidth(line, width, ""));
		const border = (text: string) => theme.fg("accent", text);
		const side = border("│");
		const rule = "─".repeat(outerWidth - 2);
		return [
			border(`╭${rule}╮`),
			...content.map((line) => `${side} ${truncateToWidth(line, width, "", true)} ${side}`),
			border(`╰${rule}╯`),
		];
	}

	const savedDraft = ui.getEditorText();
	let disposed = false;
	function dispose() {
		if (disposed) return;
		disposed = true;
		signal?.removeEventListener("abort", cancel);
		unsubscribe();
		ui.setWidget(widgetKey, undefined);
		ui.setEditorText(savedDraft);
	}
	function cancel() {
		dispose();
		done(null);
	}

	ui.setWidget(widgetKey, () => ({ render, invalidate() {} }));
	const unsubscribe = ui.onTerminalInput(handleInput);
	ui.setEditorText("");
	signal?.addEventListener("abort", cancel, { once: true });
	if (signal?.aborted) cancel();
	return { render: () => [], invalidate() {}, dispose };
}
