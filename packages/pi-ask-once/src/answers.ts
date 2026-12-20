import { type Static, Type } from "typebox";

const Option = Type.Object({
	value: Type.String({ description: "Stable value returned if selected" }),
	label: Type.String({ minLength: 1 }),
	description: Type.Optional(Type.String()),
	recommended: Type.Optional(
		Type.Boolean({ description: "Mark clear recommendations. At most one unless multiSelect is true." }),
	),
});

const maxPhrases = 4;
const maxPhraseLength = 32;

export const questionnaireParams = Type.Object({
	agreementPhrases: Type.Optional(
		Type.Array(Type.String({ minLength: 1, maxLength: maxPhraseLength }), {
			maxItems: maxPhrases,
			description:
				"Short, unambiguous equivalents of 'agree' or 'you decide' in the user's language, most natural first. Omit for English. No negations, option numbers, or punctuation.",
		}),
	),
	questions: Type.Array(
		Type.Object({
			id: Type.String({ minLength: 1, description: "Unique question identifier" }),
			label: Type.Optional(Type.String({ description: "Short display label" })),
			prompt: Type.String({ minLength: 1 }),
			options: Type.Array(Option),
			multiSelect: Type.Optional(Type.Boolean({ description: "Allow multiple compatible choices (default: false)" })),
			allowOther: Type.Optional(Type.Boolean({ description: "Allow free text (default: true)" })),
			required: Type.Optional(Type.Boolean({ description: "Require an explicit answer; cannot be delegated" })),
		}),
		{ minItems: 1 },
	),
});

export type Question = Static<typeof questionnaireParams>["questions"][number];
export type Answer = {
	id: string;
	value: string | null;
	label: string;
	wasCustom: boolean;
	index?: number;
	source: "selected" | "custom" | "recommended" | "delegated";
};

export function validateQuestions(questions: Question[]): void {
	const ids = new Set<string>();
	for (const question of questions) {
		if (ids.has(question.id)) throw new Error(`Duplicate question ID: ${question.id}`);
		ids.add(question.id);
		if (question.options.length === 0 && question.allowOther === false) {
			throw new Error(`Question ${question.id} has no way to answer`);
		}
		if (!question.multiSelect && question.options.filter((option) => option.recommended).length > 1) {
			throw new Error(`Question ${question.id} has more than one recommendation`);
		}
	}
}

export function optionAnswer(
	question: Question,
	index: number,
	source: "selected" | "recommended" = "selected",
): Answer {
	const { value, label } = question.options[index];
	return { id: question.id, value, label, index: index + 1, wasCustom: false, source };
}

export function customAnswer(question: Question, value: string): Answer {
	return { id: question.id, value, label: value, wasCustom: true, source: "custom" };
}

const englishAgreement = new Set([
	"agree",
	"agreed",
	"ok",
	"okay",
	"ok go",
	"go",
	"go ahead",
	"proceed",
	"yes",
	"sounds good",
	"looks good",
	"lgtm",
	"your call",
	"you decide",
	"use your recommendations",
	"as recommended",
]);

function normalizePhrase(text: string): string {
	return text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function createAgreement(phrases: string[] = []) {
	const local = new Map<string, string>();
	for (const phrase of phrases.slice(0, maxPhrases)) {
		if ([...phrase].length > maxPhraseLength || !/^\p{L}[\p{L}\p{M}\p{Zs}’'-]*$/u.test(phrase)) continue;
		const key = normalizePhrase(phrase);
		if (!englishAgreement.has(key)) local.set(key, phrase);
	}
	return {
		hint: ["agree", ...local.values()].join(" / "),
		matches(token: string) {
			const key = normalizePhrase(token.replace(/[.!。！]+$/u, "").replace(/^\[(.*)\]$/u, "$1"));
			return englishAgreement.has(key) || local.has(key);
		},
	};
}

export type Submission = { answers: Answer[]; freeReply?: string };

export function parseNumberedCustom(line: string) {
	const match = line.trim().match(/^([1-9]\d*)(?:(?:\.([1-9]\d*))?\s*[:：](.*)|(?:\.\s+|(?![\d.]))(.+))$/u);
	if (!match) return undefined;
	const [, question, other, afterColon, afterNumber] = match;
	return {
		number: Number(question),
		other: other === undefined ? undefined : Number(other),
		value: (afterColon ?? afterNumber).trim(),
	};
}

export function resolveAnswers(
	questions: Question[],
	selected: ReadonlyMap<string, readonly Answer[]>,
	reply: string,
	agreement = createAgreement(),
): Submission | { error: string; missingRequired?: number } {
	const answers = new Map(selected);
	const typed = new Map<string, Set<number | undefined>>();
	const freeLines: string[] = [];
	let agreed = false;

	function record(question: Question, answer: Answer): boolean {
		const seen = typed.get(question.id) ?? new Set();
		if (seen.has(answer.index) || (!question.multiSelect && seen.size)) return false;
		seen.add(answer.index);
		typed.set(question.id, seen);
		const picks = answers.get(question.id) ?? [];
		if (!question.multiSelect) answers.set(question.id, [answer]);
		else if (!picks.some((pick) => pick.index === answer.index)) answers.set(question.id, [...picks, answer]);
		return true;
	}

	const lines = reply.trim().split("\n");
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) {
			if (freeLines.length) freeLines.push(raw);
			continue;
		}
		const custom = parseNumberedCustom(line);
		if (custom) {
			const { number: q, other, value } = custom;
			const question = questions[q - 1];
			if (!question) return { error: `Unknown question: ${q}.` };
			if (question.allowOther === false || (other !== undefined && other !== question.options.length + 1)) {
				return { error: `Use a listed option or the Other number for question ${q}.` };
			}
			if (!value) return { error: `Write an answer after the question number for question ${q}.` };
			if (!record(question, customAnswer(question, value))) {
				return {
					error: question.multiSelect
						? `Use only one Other line for question ${q}.`
						: `Only one answer is allowed for question ${q}.`,
				};
			}
			continue;
		}
		const parts = line
			.split(/[,，;；、]/u)
			.map((part) => part.trim())
			.filter(Boolean);
		if (!parts.length) continue;
		const single = questions.length === 1 ? questions[0] : undefined;
		const numbered = parts.some((part) => /^\d+(?:\.(?:\d|\s|$)|\s*[:：])/u.test(part));
		if (!numbered && !parts.every((part) => agreement.matches(part)) && single?.allowOther !== false) {
			if (single && !single.required && lines.length === 1) record(single, customAnswer(single, line));
			else freeLines.push(raw);
			continue;
		}
		for (const token of parts) {
			if (agreement.matches(token)) {
				agreed = true;
				continue;
			}
			for (const choice of token.split(/\s+/u)) {
				const match = choice.match(/^([1-9]\d*)\.([1-9]\d*)$/u);
				if (!match) return { error: `Use option numbers (1.1), custom answers (2: text), or ${agreement.hint}.` };
				const q = Number(match[1]);
				const question = questions[q - 1];
				const index = Number(match[2]) - 1;
				if (question && question.allowOther !== false && index === question.options.length) {
					return { error: `Write something after ${choice}: to choose Other.` };
				}
				if (!question?.options[index]) return { error: `Unknown option: ${choice}.` };
				const answer = optionAnswer(question, index);
				if (!record(question, answer)) {
					return {
						error: typed.get(question.id)?.has(answer.index)
							? `Duplicate answer for question ${q}.`
							: `Only one answer is allowed for question ${q}.`,
					};
				}
			}
		}
	}

	const unanswered = questions.flatMap((question, i) => (answers.get(question.id)?.length ? [] : [i + 1]));
	const required = unanswered.filter((n) => questions[n - 1].required);
	if (required.length) {
		return { error: `Required [!]: number or select ${required.join(", ")}.`, missingRequired: required[0] };
	}
	const freeReply = freeLines.join("\n").trim();
	if (!freeReply && unanswered.length < questions.length) agreed = true;
	if (unanswered.length && !agreed && !freeReply) {
		return { error: `Unanswered: ${unanswered.join(", ")}. Answer them or reply ${agreement.hint}.` };
	}
	return {
		...(freeReply ? { freeReply } : {}),
		answers: questions.flatMap<Answer>((question) => {
			const picks = answers.get(question.id);
			if (picks?.length) return picks;
			if (!agreed) return [];
			const recommended = question.options.flatMap((option, index) =>
				option.recommended ? [optionAnswer(question, index, "recommended")] : [],
			);
			if (recommended.length) return recommended;
			return {
				id: question.id,
				value: null,
				label: "User delegated the decision",
				wasCustom: false,
				source: "delegated",
			};
		}),
	};
}
