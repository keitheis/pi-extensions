# Pi Agent Link

Keep tasks and reports across interactive Pi restarts on one host. Herdr Core (HC) runs the terminals; PAL stores the relationships and inbox in SQLite. A turn ending does **not** finish a task. Only an explicit report declares completion or a block. PAL adds no model tools and needs no daemon for delivery.

Requires Node.js >=26.13.1 with `node:sqlite`, Unix file permissions, a local disk, and the same OS user and Pi profile at both ends. Use `pi install npm:@keitheis/pi-pal` for the extension. Loading the extension puts its bundled `pi-pal` first on PATH for Pi and its child processes, including the bash tool. For a local checkout, run `npm run build -w @keitheis/pi-pal` first. Outside Pi, install the matching CLI separately with npm or use `npm exec --package=@keitheis/pi-pal -- pi-pal --help`.

## Run a task

Use a **new** UUID for each new session. With PAL installed in the profile, start a Parent and then a Worker (run the second launch from the Parent terminal or pass `--parent <parent-address>`). Substitute real absolute paths. HC does not necessarily inherit the calling shell's environment.

```sh
profile=/absolute/pi/agent
id=$(node -p 'crypto.randomUUID()')
hc run --bg --no-notify --label "pi.session=$id" -- /usr/bin/env \
  PI_CODING_AGENT_DIR="$profile" /absolute/bin/pi --session-id "$id"
```

PAL labels each terminal it binds with `pi.session`, including ones started by hand. A new session registers at its first model response. Check `hc get <address>` for a live Pi status, matching `pi.session` label and expected parent. Use `/pal status` and `/pal tree` to check the actual agent IDs. A terminal address, name or stored parent link alone is not proof: a shell can outlive a crashed Pi. Launch Pi directly, not behind an interactive shell. Do not reuse a stale label after switching sessions. Use the default `<profile>/sessions` location, not a custom session directory.

1. Parent: `/pal task start --agent <workerId> --key build-1 --ack manual`. `--terminal <address>` can replace `--agent`; it waits up to 60 seconds for a new Worker to register. One active assignment per worker; use a fresh key for the next one.
2. Worker: write a regular UTF-8 file (not a symlink, at most 256 KiB). Run `/pal report --key result-1 --status completed --file report.txt`. Without `--task`, it uses the active task, or else the latest one (as a late report). A message ID means the snapshot was committed, not that anyone read it. Retry identical content with the same key. For `blocked`, the owner can `/pal task unblock <taskId>`; report completion with a new key. `/pal task cancel <taskId>` does not stop the process.
3. Parent: `/pal inbox`, `/pal inbox open <messageId>`, then `/pal ack <messageId>`. With default auto ACK, a notification alone is insufficient: open in Pi and finish a successful subsequent turn on that branch, or ACK explicitly. Manual reports always await ACK.

By default reports only notify, without a model request or context injection. Only the assigning Parent can add `--wake-parent` **per task**. This can spend tokens: each eligible new message may start one idle Parent turn with an untrusted excerpt. In the TUI, click a one-line `pi-pal:report` preview to expand or collapse the excerpt. Use `/pal inbox open <messageId>` for the full report. Never execute report text. Delivery is reconciled against the transcript; a crash can leave an uncertain delivery or missed wake, not a guarantee of exactly-once external effects. Check the inbox before retrying. Avoid print mode for wake-enabled sessions.

HC normally ends children when the parent exits. For an offline report add `--outlive-parent` to the **worker's** HC launch. Reopen the original Parent with its original UUID, label, profile and working directory; a fork cannot read its mail. A surviving Worker can report its existing assignment, but its HC parent address is still the old one. Stop it and relaunch its session under the reopened Parent before assigning more work. A session reopened directly under its task owner keeps its active task; under any other parent it cannot report it. Pending reports are picked up on startup and by periodic checks (allow at least 15 seconds). An unattempted eligible wake can run on manual reopen. Lost transcripts, unknown terminal ownership and unresolved in-flight work require investigation, not reassignment by address.

## Errors, stalls and frozen workers

Starting a task authorizes PAL to spend tokens on keeping it going. This covers a Worker with a running task, and a Parent that owns an unfinished task or has not finished handling a report that woke it. Other sessions are never retried.

- **API error, after Pi's own retries:** continue after 3 minutes, then every 15 minutes, every 30 minutes after 3 hours and hourly after 6 hours, for up to 3 days. Login and rejected-request errors get one retry.
- **Stall:** after 5 minutes without model output, abort the request and continue, at most twice in a row. The Pi process is not restarted.
- **Long tool call:** alert after 30 minutes without interrupting it.
- **Frozen Pi:** a Worker with a running task updates a heartbeat every 15 seconds. The Parent raises an alert when it stops for 3 minutes while the terminal is still live. PAL never kills it.

Typing in the session or pressing Escape cancels a pending retry; so does `/reload`. Alerts for a Worker go to its Parent, as a notification or, with `--wake-parent`, as a model turn. A frozen or closed Parent cannot check its Workers. Do not also run a watchdog that restarts the same sessions.

## Managed recovery (optional)

Ordinary HC launches support **detect only**. For `resume` or `continue`, use a dedicated trusted launcher that `exec`s interactive Pi in place, forwards `"$@"`, loads PAL, and adds no prompt, watchdog or restart policy. Use canonical paths. The launcher must be executable and not group/world writable. In the private profile directory `pi-pal/` (0700), create an owner-only `launcher.json` (0600) with `{"launcher":"/absolute/launcher","exclusive":true}`. Do not grant exclusivity if HC keep, another supervisor or another writer could restart that session.

```sh
id=$(node -p 'crypto.randomUUID()')
hc run --bg --no-notify --parent "$parent_address" -- /usr/bin/env \
  PI_CODING_AGENT_DIR="$profile" /absolute/bin/pi-pal run --session "$id" -- \
  /absolute/launcher --model provider/model --thinking high
```

Use actual supported model and thinking settings. After persistence, add `--recovery resume` or `--recovery continue` to task start. Parent: `/pal recover <workerId>` previews; append `--apply` only after checking HC, both old processes and the task. Only verified managed crashes qualify. Resume reopens without a prompt. Continue may spend tokens on one request to check external results first. Backlog delivery during recovery does not authorize another wake. Use the same `pi-pal run` path for manual managed reopens, never bypass the lock with direct `pi --session`. Unknown launches or deaths can leave a lock pending; inspect before acting. The protocol cannot exclude arbitrary programs writing JSONL.

`pi-pal daemon run` runs a foreground scheduler for the profile. `--apply` explicitly authorizes eligible recovery; it does not change task policy. No service is installed. The scheduler and inbox record process start identities alongside PIDs so a reused PID does not block recovery. If the start identity is missing (including older claims) or cannot be verified, PAL waits for proof of exit rather than risk duplicate work.

## Interfaces and storage

For command equivalents replace `/pal` with `pi-pal` from the bound Pi bash environment (`HC_TERMINAL_ID`, `PI_SESSION_ID`, `PI_SESSION_FILE`, same agent directory). CLI inbox open is read-only. `--json` gives machine-readable output; exit 0 on success, 2 on usage errors, otherwise nonzero on failure. For Node, `npm install @keitheis/pi-pal` and pass the resolved agent directory. The optional `backend` defaults to HC:

```ts
import { openPal } from "@keitheis/pi-pal";

const pal = await openPal({ profileDir });
try {
	console.log(await pal.status());
} finally {
	pal.close();
}
```

Keep `<profile>/pi-pal/state.sqlite` and sidecars private (0600). Other programs running as your user can access the data. Missing SQLite disables observation with a warning. Explicit errors include `SQLITE_UNAVAILABLE`, `STORAGE`, `BUSY`, `SCHEMA`, `IDENTITY`, `STALE`, `CONFLICT` and `UNSUPPORTED`. On misdelivery, duplicate launches, lost mail or unexpected requests, stop automatic recovery and the daemon, then disable PAL. Preserve terminals and sessions. Stop all writers before a consistent SQLite backup or incompatible upgrade. Never reset the DB or copy a live main file alone.

## Real terminal acceptance (from this repository)

Use a Unix host with `hc` (tested with 0.1.23), `expect`, Node and npm on PATH. From a clean checkout:

```sh
npm ci
npm run check
npm run pack:dry
cd packages/pi-pal
npm run build
node --test test/package.test.ts
PI_PAL_E2E=1 node --test test/terminal.test.ts
PI_PAL_PI=/absolute/path/to/pi-1.11.0/bin/pi PI_PAL_E2E=1 node --test test/terminal.test.ts
```

The default CLI is the workspace Pi 1.8.0. The override must point to the npm Pi JS entry or its symlink. Verify both version diagnostics and a passing **named** terminal test for each; the ordinary suite alone does not run AC-11. Missing prerequisites mean unverified, not a pass.

The test creates a temporary HOME, XDG directories, HC session and Pi profile, disables HC notes, uses a loopback counting provider and launches only its own terminals. Expect attaches to the grandchild, reads `PAL-ready` and sends Ctrl+\\ to detach without ending it. To repeat by hand in your own disposable setup, use the launch steps above for three generations, `hc attach <grandchild-address>`, then Ctrl+\\ and `hc get <grandchild-address>` (still live). Compare `/pal` output and `hc read` with the session JSONL and read-only SQLite `agents`, `bindings`, `messages`, `receipts` and `tasks` rows. Check quiet delivery (+0 requests), two opt-in reports (+1 each), identical retry (+0), offline commit, reopening and ACK, and no second notification after another reopen. Quitting the surviving Worker must end the default grandchild. The automated run also makes its own managed Pi exit 1 and checks detect (no launch), resume (new address, same session, no request), continue (one request) and rejection with `--keep`. Do not crash or stop unrelated terminals.
