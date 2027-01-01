# @keitheis/pi-pal

## 1.1.1

### Patch Changes

- cd07a9a: Move transient database-busy warnings to debug output (`NODE_DEBUG=pi-pal`). Inbox retries continue as before.

## 1.1.0

### Minor Changes

- 17657ab: Show worker report excerpts as one-line previews in Pi. Click a preview to expand or collapse it.

## 1.0.1

### Patch Changes

- 819e47a: Expose the bundled `pi-pal` CLI on Pi’s PATH when the extension loads, without requiring a global installation.

## 1.0.0

### Major Changes

- 829cd71: Introduce Pi Agent Link (`/pal`, `pi-pal` CLI, and Node API) for local Pi agents running in Herdr Core terminals. Parents can assign tasks, and workers can report completion or blockers even while the parent is offline. Tasks and report inboxes persist across restarts in a private SQLite database per Pi profile.

  Reports notify the parent without starting a model turn by default. Parents can opt into automatic wake-ups per task and configure crash recovery for managed workers.

  Sessions with assigned work continue by themselves after API errors and stalled model requests. Parents are alerted about long tool calls, exhausted retries and frozen workers. A worker session reopened under the same parent keeps its task.

### Patch Changes

- 0579492: Recover inbox deliveries and scheduler ownership after verified PID reuse. Skip HC lookups for inactive agents while keeping them visible in the tree.
