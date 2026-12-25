---
"@keitheis/pi-pal": minor
---

Introduce Pi Agent Link (`/pal`, `pi-pal` CLI, and Node API) for local Pi agents running in Herdr Core terminals. Parents can assign tasks, and workers can report completion or blockers even while the parent is offline. Tasks and report inboxes persist across restarts in a private SQLite database per Pi profile.

Reports notify the parent without starting a model turn by default. Parents can opt into automatic wake-ups per task and configure crash recovery for managed workers.

Sessions with assigned work continue by themselves after API errors and stalled model requests. Parents are alerted about long tool calls, exhausted retries and frozen workers. A worker session reopened under the same parent keeps its task.
