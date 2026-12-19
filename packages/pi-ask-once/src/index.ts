import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { questionnaireParams, validateQuestions } from "./answers.ts";
import { askQuestions } from "./screen.ts";

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "questionnaire",
		label: "Questionnaire",
		description:
			"Ask questions in Pi's TUI. The user can pick options, type numbered answers, or reply in free text. Required questions need a numbered answer or a checked choice.",
		promptSnippet: "Ask the user one or more numbered questions in an interactive questionnaire",
		promptGuidelines: [
			"Use questionnaire for decisions that need user input. Group related questions in one call and call it on its own, before any tool calls that depend on the answers.",
			"In questionnaire, set required=true only when the user must answer personally. Use multiSelect=true for compatible choices that can be combined. Mark clear recommendations, at most one per single-select question.",
			"Leave allowOther enabled unless the answer must be one of the listed options. An unnumbered reply to multiple questions is passed through as written, not treated as approval or delegation.",
			"For non-English conversations, provide questionnaire agreementPhrases in the user's language: short explicit ways to accept recommendations or delegate remaining optional decisions. Never include refusals, uncertain replies or individual option labels.",
			"If questionnaire is unavailable, list all numbered questions and choices in chat with [!], [multi] and (recommended) as appropriate. Wait for an explicit answer to every required question, and only use defaults or make delegated decisions on unanswered optional questions if the user explicitly agrees (e.g. agree or a local equivalent). Cancellation is not approval.",
		],
		parameters: questionnaireParams,
		executionMode: "sequential",
		async execute(_id, { questions, agreementPhrases }, signal, _onUpdate, ctx) {
			validateQuestions(questions);
			if (ctx.mode !== "tui") {
				return {
					content: [
						{
							type: "text",
							text: "Questionnaire UI requires the TUI. No answers were collected; ask in chat and wait for a reply.",
						},
					],
					details: { questions, answers: [], cancelled: true },
					isError: true,
				};
			}
			const submission = await askQuestions(ctx.ui, questions, signal, agreementPhrases);
			if (!submission) {
				return {
					content: [{ type: "text", text: "User cancelled the questionnaire. No answers or approval were submitted." }],
					details: { questions, answers: [], cancelled: true },
					terminate: true,
				};
			}
			const { answers, freeReply } = submission;
			const byId = new Map(questions.map((question, i) => [question.id, { question, number: i + 1 }]));
			const lines = answers.map((answer) => {
				const entry = byId.get(answer.id);
				if (!entry) throw new Error(`Unknown question: ${answer.id}`);
				const choice = answer.index ? `${entry.number}.${answer.index} ` : "";
				const value = answer.value !== null && answer.value !== answer.label ? ` [value: ${answer.value}]` : "";
				return `${entry.question.label || answer.id} (${answer.id}): ${choice}${answer.label}${value} (${answer.source})`;
			});
			if (freeReply) lines.push(`Unnumbered reply:\n${freeReply}`);
			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details: { questions, ...submission, cancelled: false },
			};
		},
		renderCall({ questions }, theme) {
			const count = Array.isArray(questions) ? questions.length : 0;
			return new Text(
				`${theme.fg("toolTitle", theme.bold("questionnaire"))} ${theme.fg("muted", `${count} question${count === 1 ? "" : "s"}`)}`,
				0,
				0,
			);
		},
	});
}
