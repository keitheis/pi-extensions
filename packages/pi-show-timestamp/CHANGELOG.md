# Changelog

## 1.2.0

### Minor Changes

- cc3e367: Hide the date for today's timestamps in the default format: `13:58` instead of `12-16 13:58`. Other days still show `MM-DD HH:mm`, and a custom `format` is unchanged.

## 1.1.1

### Patch Changes

- e20b76f: Highlight the optional custom timestamp format in the package README.

## 1.1.0

### Minor Changes

- f647408: Add an optional `format` setting in `show-timestamp.json` for a custom timestamp display format, e.g. `"YYYY-MM-DD HH:mm"`.

## 1.0.1

- Initial release: minute timestamps after each prompt, each settled agent turn, and on each tool's "Took" line.
- `/show-timestamp on|off` toggle, saved in `<agent dir>/show-timestamp.json`.
