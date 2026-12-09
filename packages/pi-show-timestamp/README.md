# 🕒 pi-show-timestamp

[![npm](https://img.shields.io/npm/v/@keitheis/pi-show-timestamp)](https://www.npmjs.com/package/@keitheis/pi-show-timestamp) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Know _when_ things happened in a [Pi](https://pi.dev) session. Adds quiet, dim, right-aligned minute
timestamps to the interactive transcript.

![pi-show-timestamp: dim minute timestamps after a tool's Took line, an agent reply, and a prompt](https://raw.githubusercontent.com/keitheis/pi-extensions/main/assets/pi-show-timestamp/preview.png)

## Features

- A timestamp row after each prompt, `Took 1.2s` line, and the agent settles.
- Format `MM-DD HH:MM` in local time; the `YYYY-` is hidden when it is current year.
- Stored as custom session entries, so they survive reload and resume — and are **never sent to the model**.
- Toggle live with `/show-timestamp on|off`; hidden rows collapse without leaving blank lines.

## Install

```bash
pi install npm:@keitheis/pi-show-timestamp
```

Try it without installing permanently:

```bash
pi -e npm:@keitheis/pi-show-timestamp
```

## What It Looks Like

```text
> fix test
                                                    12-09 14:32
  bash npm test
  Took 4.1s                                         12-09 14:33

Done.
                                                    12-09 14:33
```

## Commands

| Command               | Effect                          |
| --------------------- | ------------------------------- |
| `/show-timestamp`     | Show whether timestamps are on. |
| `/show-timestamp on`  | Show timestamps.                |
| `/show-timestamp off` | Hide timestamps.                |

## Settings

The on/off choice is saved in `<agent dir>/show-timestamp.json` (usually `~/.pi/agent/show-timestamp.json`):

```json
{ "enabled": true }
```

## Notes

- Timestamps only render in TUI mode. Entries are still recorded in other modes.

## License

MIT. See [`LICENSE`](./LICENSE).
