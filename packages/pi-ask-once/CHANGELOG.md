# @keitheis/pi-ask-once

## 1.1.3

### Patch Changes

- a10a5c0: Press Enter on a checked option to keep your picks and return to the input. A hint shows that Enter submits your reply, including when every question has a recommendation.

## 1.1.2

### Patch Changes

- b35de2f: On empty Enter, check every recommended option and focus the first question without a recommendation. If no options are recommended, focus the first question’s first option.
- 5128380: When every question has a recommendation, empty Enter checks all recommendations and scrolls to the last one. Press Enter again in the input to submit.

## 1.1.1

### Patch Changes

- d9c3c40: On empty Enter, focus the first question’s first recommended option or, if none is recommended, its first option. Leave it unchecked.
- 5974e28: Highlight the required [!] mark in the theme warning color.

## 1.1.0

### Minor Changes

- 431f385: Submitting numbered answers or checked choices without a separate free reply now accepts recommendations or delegates remaining optional questions without `agree`. Custom answers also accept `2. text`.
- ca553eb: Start at the first question with an empty Enter. Tab through questions and the editor, cycle headings with ←/→, h/l or a/d, and move through all headings and answers with ↑/↓, k/j or w/s.

## 1.0.1

### Patch Changes

- eeb30dd: Add a questionnaire screenshot to the README.

## 1.0.0

### Major Changes

- Initial release of pi-ask-once.
