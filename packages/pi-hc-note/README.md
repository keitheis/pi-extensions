# 📨 pi-hc-note

[![npm](https://img.shields.io/npm/v/@keitheis/pi-hc-note)](https://www.npmjs.com/package/@keitheis/pi-hc-note) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Shows `<hc>…</hc>` notes, the reports and alerts that hc (herdr-core) terminals send to a [Pi](https://pi.dev) session, as a readable block instead of raw tags.

## Features

- The header shows `⇠ hc` in bold with the theme’s accent color, followed by the sender when `from` is present: a dim `· address` and the terminal name in the accent color, with a trailing parent address such as `-t1v4` dimmed.
- A `Full report: <path>` ending moves to its own `Report:` line, with the path as code.
- A `See: <command>` ending (for example `See: hc read t1ck`) moves to its own line, with the command as code.
- An `undecided:` sentence (for example `One undecided: …`) starts its own paragraph with a `⚠` mark.
- Display only: the session and the text **sent to the model keep the original note**.

## Install

```bash
pi install npm:@keitheis/pi-hc-note
```

Try it without installing permanently:

```bash
pi -e npm:@keitheis/pi-hc-note
```

## What It Looks Like

Before:

```text
<hc from="t1bs miser-ts-2066">Test Miser done: 18 to 9 cases, 115 passed. One undecided: I dropped
the /enrol cases as duplicates of /users. Full report: /Users/me/.local/state/hc-reports/miser.md</hc>
```

After:

```text
⇠ hc · t1bs miser-ts-2066

Test Miser done: 18 to 9 cases, 115 passed.

⚠ One undecided: I dropped the /enrol cases as duplicates of /users.

Report: /Users/me/.local/state/hc-reports/miser.md
```

## Notes

- Notes only change in TUI mode, and only in user messages.
- Text outside a note, and messages without a note, are shown as before.

## License

MIT. See [`LICENSE`](./LICENSE).
