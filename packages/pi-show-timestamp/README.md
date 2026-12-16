# 🕒 pi-show-timestamp

[![npm](https://img.shields.io/npm/v/@keitheis/pi-show-timestamp)](https://www.npmjs.com/package/@keitheis/pi-show-timestamp) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Adds dim, right-aligned timestamps to [Pi](https://pi.dev) prompts, replies, and tool runs.
Use the optional [`format`](#custom-format) setting in `show-timestamp.json` to customize the display—for example, `hh:mm:ss A` shows `02:32:07 PM`.

![pi-show-timestamp: dim minute timestamps after a tool's Took line, an agent reply, and a prompt](https://raw.githubusercontent.com/keitheis/pi-extensions/main/assets/pi-show-timestamp/preview.png)

## Features

- Timestamps appear after each prompt and settled agent turn, and at the end of each tool’s `Took` line.
- Defaults to `HH:mm` for today and `MM-DD HH:mm` for other days, in local time, with a `YYYY-` prefix for dates outside the current year.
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

### Custom Format

Add an optional `format` to change how timestamps are displayed:

```json
{ "enabled": true, "format": "YYYY-MM-DD HH:mm" }
```

| Token  | Meaning                   | Example |
| ------ | ------------------------- | ------- |
| `YYYY` | Four-digit year           | `2026`  |
| `YY`   | Two-digit year            | `26`    |
| `MM`   | Month, `01`–`12`          | `12`    |
| `DD`   | Day of month, `01`–`31`   | `09`    |
| `HH`   | Hour, `00`–`23`           | `14`    |
| `hh`   | Hour, `01`–`12`           | `02`    |
| `mm`   | Minute                    | `32`    |
| `ss`   | Second                    | `07`    |
| `A`    | `AM` or `PM`              | `PM`    |
| `[…]`  | Literal text, shown as is | `[at]`  |

Other characters are shown as is. For example, `"[on] MM/DD hh:mm A"` shows `on 12/09 02:32 PM`. Times are local.
Without `format` (or with an empty or non-string one), the default is used: `HH:mm` for today, `MM-DD HH:mm` for other days, with the year when it is not the current one. A custom `format` always shows what it names, today included. The format is read
when Pi starts or reloads (`/reload`); `/show-timestamp on|off` keeps it.

## Notes

- Timestamps only render in TUI mode. Entries are still recorded in other modes.

## License

MIT. See [`LICENSE`](./LICENSE).
