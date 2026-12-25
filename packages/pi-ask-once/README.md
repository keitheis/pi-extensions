# pi-ask-once

**See all questions together. Answer once.**

- Lists every question, option, and recommendation at once. No more switching tabs.
- Pick options with the keyboard, type or paste numbered answers, or mix both in one reply.

![Pi questionnaire showing numbered choices and recommendations above the input box](https://raw.githubusercontent.com/keitheis/pi-extensions/main/assets/pi-ask-once/preview.png)

For example, type `2.1` to pick the first option for question 2 and accept the recommendations for the remaining optional questions. Pi decides where there’s no recommendation. Always answer `[!]` questions yourself.

## Install

```bash

pi install npm:@keitheis/pi-ask-once
```

To try it from source: `pi --no-extensions -e ./packages/pi-ask-once`.

The extension registers the same `questionnaire` tool as Pi's `questionnaire.ts` example. Remove or disable the old extension before loading this one. No skill is needed. Ask Pi to “use questionnaire to ask me all the open decisions.”

## Answer in the TUI

Press Enter with an empty input and no picks to check every recommended option. Focus moves to the first option of the first question without a recommendation. If every question has a recommendation, the list scrolls to the last recommended option and focus returns to the input. Press Enter again to submit. With text or checked choices, Enter in the input submits your reply. Pi restores your draft when the questionnaire closes.

- **Questions:** Tab visits each question heading, then returns to the input. Shift+Tab goes in reverse. In the picker, ←/→, `h`/`l`, or `a`/`d` cycle between headings. Press `i` to return to the input directly.
- **Move:** ↑/↓, `k`/`j`, or `w`/`s` move through every heading and answer, wrapping at both ends. Enter on a heading moves to its checked or first option.
- **Pick:** Space toggles a choice. Enter on a checked option keeps your picks and returns to the input. Press Enter again to submit. On an unchecked option, Enter selects and advances, or just advances for `[multi]`.
- **Type:** Enter `1.2, 2.1` for numbered choices or `2: text`, `2 text`, or `2. text` for your own answer. Shift+Enter adds a line. Typed answers replace single picks and combine with `[multi]` picks.
- **Delegate:** Submitting numbered answers or checked choices accepts recommendations for the remaining optional questions. You can also type `agree` or `you decide` without picking anything.
- **Required questions:** If you submit a reply with a `[!]` question still unanswered, Pi jumps to the first one and checks any recommended choices for review. Press Enter to keep a checked recommendation and return to the input, or Space to toggle it. This does not submit the questionnaire.
- **Reply freely:** An unnumbered reply to multiple questions doesn’t imply agreement. To skip optional questions in a numbered reply, add a free reply on its own line without `agree`.
- **Scroll or cancel:** Ctrl+PgUp/PgDn scrolls. Esc returns from the input to the choices. Press Esc there to cancel.

For example:

```text
1. Output format?
   1.1 Markdown (recommended)
   1.2 Plain text
   1.3 Other (reply 1: …)

2. [!] Where should I save the file?
   2.1 docs/
   2.2 Other (reply 2: …)
```

Reply `2.1` for Markdown in `docs/`, or choose plain text and specify a path:

```text
1.2
2: notes/draft.txt
```

## Tool arguments

Each item in `questions` needs an `id`, a `prompt`, and `options` with `value` and `label`.

- `required: true` prevents delegation. `allowOther: false` disables custom answers.
- Mark one option `recommended: true`, or several with `multiSelect: true`. Each selection gets its own `details.answers` entry with the same question ID.
- For non-English conversations, pass up to four local equivalents of “agree” or “you decide” in the top-level `agreementPhrases` array (32 characters each, no numbers or separators).

RPC and print modes collect no answers. Ask in chat instead.
