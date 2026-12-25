# pi-role-memory

Keep experience for a named role across Pi sessions and model changes. Requires Node ≥26.13.1 with SQLite/FTS5. No service, HC or Pi Agent Link required.

```sh
pi install npm:@keitheis/pi-role-memory
pi --memory-role lead
```

Alternatively run `/rmem bind lead` before the first message. IDs use lowercase ASCII letters, digits and hyphens (1–80 characters). Binding is temporary until Pi persists the custom session entry. Resume and reload verify the session ID and profile; a fork or new session does not inherit a role. Start a **clean new session** to switch roles: a fork may still contain prior conversation.

## Work with memory

- Ask Pi to remember a correction. The foreground tools `role_memory_save` and `role_memory_update` take a short summary, kind, reason, scope and `refs: ["current"]` (the current user entry, not arbitrary model-supplied evidence). Updates require ID and expected version. Tools cannot choose a role, confirm Owner authority or erase history. The result is authoritative only after commit.
- `/rmem status`, `list` (including inactive entries), `search <query>`, `export json` and `export md` display role-local data. Export displays the active snapshot, not a second source of truth. `/rmem verify <id>` records a local evidence check on an observed active memory without conferring Owner status. `role_memory_update` can archive or withdraw an active non-Owner experience without erasing history. `/rmem edit <id>` opens the editor; check the original evidence before confirming locally as Owner. `/rmem forget <id>` withdraws rather than deletes.
- `role_memory_search` finds active entries (English FTS5 phrases or literal substring for Chinese and Jira keys); `role_memory_read` returns evidence, optional `history` or `validAt` and `knownAt` in UTC epoch milliseconds. Valid and recorded intervals include their start but exclude the end.
- Each request uses a single ephemeral snapshot, not appended conversation history. Recall filters scope first: `project`, `repo`, `taskId`, `phase`. The default repo is the absolute working directory; supply a stable repo ID via the event for cross-worktree matching. Explicit local events override prompt hints like `phase=review`. Unscoped preferences, decisions, strategies and lessons have a separate budget. Check current SHA, CI and authority before acting. A binding never conveys mailbox, workspace or publication rights.
- `/rmem reflect <question>` asks for synthesis with counterexamples and evidence, without writing memories. `/rmem reflect` queues a manual consolidation. `/rmem retry <event-id>` reopens a failed review. Check status for errors, usage, weekly suggestion and evidence-backed recurrence counts. Missing outcomes mean unevaluated.

## Configuration

Set environment variables before launching Pi. Use exact `provider/model` IDs from Pi. No fallback. `off` disables inference for that trigger.

| Variable                            | Purpose                                                                    | Default               |
| ----------------------------------- | -------------------------------------------------------------------------- | --------------------- |
| PI_RMEM_REQUEST, PI_RMEM_CORRECTION | Optional second model validating the foreground proposal                   | current Pi tools only |
| PI_RMEM_TASK                        | Review a durable task checkpoint                                           | pending               |
| PI_RMEM_WEEKLY                      | Consolidate new data once per UTC week                                     | pending               |
| PI_RMEM_REFLECT                     | Answer a read-only question                                                | unavailable           |
| PI_RMEM_PAL                         | Set to `on` for optional `@keitheis/pi-pal` status and cancellation checks | off                   |

Only enable models approved to receive role data. Background inference has no tools. Jobs run while Pi is idle, lease one item per role, discard stale results and back off after errors (three attempts). Pending work resumes on the next binding. No offline daemon.

## Workflow integration

Install the executable on PATH (`npm install -g @keitheis/pi-role-memory`, or build this workspace and use its bin). Before sending a report, from the bound Pi bash tool with `PI_SESSION_ID`, `PI_SESSION_FILE` and the same `PI_CODING_AGENT_DIR`:

```sh
echo '{"summary":"Reviewed","sourceRefs":["PR-42@abc1234"]}' | pi-role-memory checkpoint task-42 reviewed
```

A retry with the same task, key and payload returns the same ID. A different payload conflicts. A missing checkpoint is a visible gap, **not** a reason to suppress a normal report. There is no shared transaction with PAL. A checkpoint, completed report or ACK does not prove acceptance. Optional PAL integration calls only the public `status()` on the local session, never opens or acknowledges mail. When explicitly enabled, unavailable PAL status pauses reviews rather than ignoring possible cancellation.

Same-process adapters may emit `rmem:context` (scope object), `rmem:cancel` (task ID), and separate `rmem:reported`, `rmem:received`, `rmem:accepted` ({taskId, ref, version}; acceptance requires a version). Emit `rmem:outcome` only for an evidenced applicable correction opportunity with {taskId, id, version, ref, repeated: boolean}. No automatic replay or tuning.

## Privacy and limits

SQLite under `<profile>/pi-role-memory/roles/<role>/memory.sqlite` is authoritative. Private directories and files plus application boundaries are not a sandbox against programs running as your OS account. Store only short non-sensitive summaries and opaque references, never transcripts, credentials or raw outputs. Format and common-secret checks cannot detect every secret or paraphrase. Custom-message wakes cannot cite a prior user turn. Extensions that append a custom message after user input can therefore block saving that input. A rejected proposal fails the whole review; inspect status and retry after resolving the cause. Mark relays with `<hc from="…">` or a dispatch label; unmarked launch briefs appear as ordinary user input and can become observed experience, never Owner confirmation. References point back to original evidence; removing that session can make evidence unavailable. History, checkpoint summaries and usage records remain after withdrawal. There is no permanent deletion tool.
