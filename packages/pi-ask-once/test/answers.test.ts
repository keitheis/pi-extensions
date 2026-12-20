import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgreement, optionAnswer, type Question, resolveAnswers, validateQuestions } from "../src/answers.ts";

const options = [
	{ value: "markdown", label: "Markdown", recommended: true },
	{ value: "text", label: "Plain text" },
];
const questions: Question[] = [
	{ id: "format", prompt: "Which format?", options },
	{ id: "path", prompt: "Where?", options: [{ value: "docs", label: "docs/" }], required: true },
	{ id: "name", prompt: "What name?", options: [] },
];

test("partial answers fill unanswered optional questions without explicit agreement", () => {
	const result = resolveAnswers(questions, new Map(), "2.1");
	assert.deepEqual(resolveAnswers(questions, new Map([["path", [optionAnswer(questions[1], 0)]]]), ""), result);
	assert.deepEqual(resolveAnswers(questions, new Map(), "2.1, [OK go]!"), result);
	assert.ok("error" in resolveAnswers([questions[0]], new Map(), ""));
	assert.ok("answers" in result);
	const answers = result.answers.map(({ value, source }) => [value, source]);
	assert.deepEqual(answers, [
		["markdown", "recommended"],
		["docs", "selected"],
		[null, "delegated"],
	]);
});

test("localized agreement is scoped to one questionnaire and cannot replace numbered choices", () => {
	const agreement = createAgreement(["D’accord", "お任せします", "2.1", " "]);
	for (const phrase of ["d’accord!", "お任せします。"]) {
		assert.ok("answers" in resolveAnswers(questions, new Map(), `2.1, ${phrase}`, agreement));
		assert.ok("error" in resolveAnswers(questions, new Map(), `2.1, ${phrase}`));
	}
	for (const reply of ["2.1, don't go", "2.1, 不同意", "2.1, go?", "2.1, ..."]) {
		assert.ok("error" in resolveAnswers(questions, new Map(), reply, agreement), reply);
	}
});

test("agreement cannot fill a required question, even with a recommendation", () => {
	const required = [{ ...questions[0], required: true }];
	const result = resolveAnswers(required, new Map(), "agree");
	assert.match("error" in result ? result.error : "", /Required .*1/);
});

test("batch reply overrides keyboard picks and keeps custom text", () => {
	const selected = new Map([["format", [optionAnswer(questions[0], 0)]]]);
	const result = resolveAnswers(questions, selected, "1.2\n2.2: my notes, 2026.md");
	assert.ok("answers" in result);
	assert.deepEqual(
		result.answers.map(({ value }) => value),
		["text", "my notes, 2026.md", null],
	);
	assert.equal(selected.get("format")?.[0].value, "markdown");
});

test("multi-select merges distinct choices and Other without relaxing single-select or required rules", () => {
	const multi = { ...questions[0], multiSelect: true, required: true };
	const selected = new Map([["format", [optionAnswer(multi, 0)]]]);
	const result = resolveAnswers([multi], selected, "1.1, 1.2\n1: HTML");
	assert.ok("answers" in result);
	const values = result.answers.map(({ value }) => value);
	assert.deepEqual(values, ["markdown", "text", "HTML"]);
	assert.ok("error" in resolveAnswers([multi], new Map(), "agree"));
	assert.ok("error" in resolveAnswers([multi], new Map(), "1.1, 1.1"));
	assert.ok("error" in resolveAnswers([questions[0]], new Map(), "1.1, 1.2"));
});

test("agreement accepts all multi-select recommendations only for unanswered questions", () => {
	const multi = { ...questions[0], multiSelect: true, options: options.map((o) => ({ ...o, recommended: true })) };
	validateQuestions([multi]);
	assert.throws(() => validateQuestions([{ ...multi, multiSelect: false }]), /more than one recommendation/);
	for (const reply of ["agree", "1.2, agree"]) {
		const result = resolveAnswers([multi], new Map(), reply);
		assert.ok("answers" in result);
		const values = result.answers.map(({ value }) => value);
		assert.deepEqual(values, reply === "agree" ? ["markdown", "text"] : ["text"], reply);
	}
});

test("a single question accepts a direct text reply without treating it as agreement", () => {
	const question = questions[0];
	const reply = "我想用 HTML，保留表格";
	const selected = new Map([[question.id, [optionAnswer(question, 0)]]]);
	const result = resolveAnswers([question], selected, reply);
	assert.ok("answers" in result, JSON.stringify(result));
	assert.deepEqual(
		result.answers.map(({ value, source }) => [value, source]),
		[[reply, "custom"]],
	);
	const required = resolveAnswers([{ ...question, required: true }], new Map(), reply);
	assert.match("error" in required ? required.error : "", /Required .*1/);
	assert.ok("error" in resolveAnswers([{ ...question, allowOther: false }], new Map(), reply));
	assert.ok("error" in resolveAnswers(questions, new Map(), reply));
	assert.ok("error" in resolveAnswers([question], new Map(), "1.9, agree"));
	assert.ok("error" in resolveAnswers([question], new Map(), "1.3"));
	assert.ok("error" in resolveAnswers([question], new Map(), "1:"));
});

test("a batch can submit a free reply without picking or delegating optional questions", () => {
	const reply = "先不要存檔，等我確認格式\n\n不要把這句當成同意，okay";
	const optional = resolveAnswers([questions[0], questions[2]], new Map(), reply);
	assert.deepEqual(optional, { answers: [], freeReply: reply });
	const blocked = resolveAnswers(questions, new Map(), reply);
	assert.match("error" in blocked ? blocked.error : "", /Required .*2/);
});

test("numbered text in each supported form answers a required question alongside a free reply", () => {
	const freeReply = "其他設定暫緩決定";
	for (const numbered of ["2:自訂答案", "2 自訂答案", "2. 自訂答案", "2自訂答案"]) {
		const result = resolveAnswers(questions, new Map(), `${numbered}\n${freeReply}`);
		assert.ok("answers" in result, JSON.stringify(result));
		const answers = result.answers.map(({ id, value, source }) => [id, value, source]);
		assert.deepEqual(answers, [["path", "自訂答案", "custom"]], numbered);
		assert.equal(result.freeReply, freeReply);
	}
	assert.ok("error" in resolveAnswers(questions, new Map(), "4自訂答案\n2.1"));
});

test("a mistyped or ambiguous reply does not submit", () => {
	for (const reply of ["2.9, agree", "2.2, agree", "2.1, 2.1, agree"]) {
		assert.ok("error" in resolveAnswers(questions, new Map(), reply), reply);
	}
});
