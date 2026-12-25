import type { DatabaseSync } from "node:sqlite";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Backend, Binding } from "./backend.ts";
import { requireCurrent, token } from "./registry.ts";
import type { Store } from "./store.ts";

const minute = 60_000;
const hour = 60 * minute;
const firstRetry = 3 * minute;
const retrySteps = [
	[3 * hour, 15 * minute],
	[6 * hour, 30 * minute],
	[72 * hour, hour],
];
const silent = 5 * minute;
const slowTool = 30 * minute;
const maxStalls = 2;
const frozenTicks = 12;
const permanent =
	/not logged in|auth login|not installed|status 40[0134]\b|authentication|unauthorized|permission|invalid[ _]request|(token|session|credential|login)\S* (has |is )?expired|invalid canonical block|request lost|missing its initial user message|conflicting auth/i;

export function retryGap(age: number) {
	return retrySteps.find(([limit]) => age < limit)?.[1];
}

function alertOwner(db: DatabaseSync, taskId: unknown, text: string) {
	db.prepare("INSERT INTO alerts(task_id,text) VALUES(?,?)").run(String(taskId), text);
}

export function watch(store: Store, actor: Binding, backend: Backend, pi: ExtensionAPI, ctx: ExtensionContext) {
	const id = actor.agentId;
	const tools = new Map<string, { name: string; started: number; told: boolean }>();
	const beats = new Map<string, { beat: number; ticks: number; told: boolean }>();
	let failure: { since: number; sent: number; count: number; message: string } | undefined;
	let error: string | undefined;
	let waiting = false;
	let prompting = false;
	let active = Date.now();
	let lastTick = Date.now();
	let stalls = 0;
	let stall: "aborting" | "continue" | "told" | undefined;

	function involved() {
		return store.write((db) => {
			requireCurrent(db, actor);
			return !!db
				.prepare(
					`SELECT 1 FROM tasks WHERE worker_id=? AND state='running'
 UNION ALL SELECT 1 FROM tasks WHERE owner_id=? AND state IN ('running','blocked')
 UNION ALL SELECT 1 FROM messages m JOIN deliveries d ON d.message_id=m.id WHERE m.recipient_id=? AND d.wake=1 AND m.state!='acknowledged'`,
				)
				.get(id, id, id);
		});
	}
	function warn(text: string) {
		ctx.ui.notify(`Pi Agent Link: ${text}`, "warning");
		store.write((db) => {
			const task = db.prepare("SELECT id FROM tasks WHERE worker_id=? AND state='running'").get(id);
			if (task) alertOwner(db, task.id, text);
		});
	}
	function reset() {
		failure = undefined;
		error = undefined;
		stall = undefined;
		stalls = 0;
	}
	function checkRun(now: number) {
		if (prompting) {
			for (const tool of tools.values()) tool.started = now;
			active = now;
			return;
		}
		for (const tool of tools.values())
			if (!tool.told && now - tool.started >= slowTool && involved()) {
				tool.told = true;
				warn(`tool ${tool.name} has run for ${Math.round((now - tool.started) / minute)} min; not interrupted`);
			}
		if (!waiting || now - active < silent || stall === "told" || !involved()) return;
		if (stall === "aborting" || stalls >= maxStalls) {
			warn(
				stall === "aborting"
					? "the stalled model request did not stop when aborted"
					: `no model output for 5 min after ${stalls} continuations; not continued again`,
			);
			stall = "told";
			return;
		}
		stalls++;
		stall = "aborting";
		active = now;
		ctx.abort();
	}
	function checkIdle(now: number) {
		if (ctx.hasPendingMessages()) return;
		if (stall === "continue") {
			if (!involved()) return;
			stall = undefined;
			pi.sendUserMessage(
				"Pi Agent Link: the model request stalled with no output and was aborted. Check the state of anything you were in the middle of, then continue the task from there.",
			);
			return;
		}
		if (!failure) return;
		const gap = failure.count ? retryGap(now - failure.since) : firstRetry;
		if (gap !== undefined && now - failure.sent < gap) return;
		if (!involved()) return;
		const text = failure.message.slice(0, 200);
		if (gap === undefined || (failure.count && permanent.test(failure.message))) {
			warn(`still failing after ${failure.count} retries; not retried again: ${text}`);
			failure = undefined;
			return;
		}
		failure.sent = now;
		failure.count++;
		pi.sendUserMessage(
			`Pi Agent Link: your last turn failed with an API error (${text}). Continue the task where you left off.`,
		);
	}
	async function checkWorkers() {
		const rows = store.write((db) => {
			requireCurrent(db, actor);
			db.prepare(
				`INSERT INTO heartbeats(agent_id,beat) SELECT worker_id,1 FROM tasks WHERE worker_id=? AND state='running'
 ON CONFLICT(agent_id) DO UPDATE SET beat=beat+1`,
			).run(id);
			return db
				.prepare(
					`SELECT t.id,h.beat,b.address,json_extract(b.identity,'$.terminal') AS terminal FROM tasks t
 JOIN agents a ON a.id=t.worker_id JOIN bindings b ON b.agent_id=a.id AND b.generation=a.generation
 JOIN heartbeats h ON h.agent_id=a.id
 WHERE t.owner_id=? AND t.state='running' AND json_extract(b.identity,'$.active')=1`,
				)
				.all(id);
		});
		for (const task of beats.keys()) if (!rows.some((row) => row.id === task)) beats.delete(task);
		for (const row of rows) {
			const task = String(row.id);
			const seen = beats.get(task);
			if (seen?.beat !== row.beat) {
				beats.set(task, { beat: Number(row.beat), ticks: 0, told: false });
				continue;
			}
			if (seen.told || ++seen.ticks < frozenTicks) continue;
			seen.told = true;
			const terminal = await backend.inspect(String(row.address));
			if (terminal?.state === "live" && token(terminal) === row.terminal)
				store.write((db) =>
					alertOwner(
						db,
						task,
						`Pi in ${row.address} has not responded for ${(frozenTicks * 15) / 60} min and may be frozen; inspect it before killing it`,
					),
				);
		}
	}
	function deliver() {
		const idle = ctx.isIdle();
		const branch = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
		const alerts = store.write((db) => {
			requireCurrent(db, actor);
			const rows = db
				.prepare(
					`SELECT x.id,x.text,x.task_id,t.key,t.wake_parent,a.owner_leaf,b.address FROM alerts x
 JOIN tasks t ON t.id=x.task_id JOIN agents w ON w.id=t.worker_id
 JOIN bindings b ON b.agent_id=w.id AND b.generation=w.generation
 LEFT JOIN assignments a ON a.task_id=t.id WHERE t.owner_id=? AND x.delivered=0 ORDER BY x.id`,
				)
				.all(id)
				.map((row) => ({
					id: row.id,
					text: `Pi Agent Link: task ${row.key} (${row.task_id}, terminal ${row.address}): ${row.text}`,
					wake: row.wake_parent === 1 && branch.has(String(row.owner_leaf)),
				}))
				.filter((row) => idle || !row.wake);
			for (const row of rows) db.prepare("UPDATE alerts SET delivered=1 WHERE id=?").run(row.id);
			return rows;
		});
		for (const { text, wake } of alerts) if (!wake) ctx.ui.notify(text, "warning");
		const content = alerts.filter((row) => row.wake).map((row) => row.text);
		if (content.length)
			pi.sendMessage({ customType: "pi-pal:alert", content: content.join("\n"), display: true }, { triggerTurn: true });
		return content.length > 0;
	}
	return {
		turnStart() {
			waiting = true;
			active = Date.now();
		},
		activity(assistantDone = false) {
			active = Date.now();
			if (assistantDone) waiting = false;
		},
		toolStart(callId: string, name: string) {
			tools.set(callId, { name, started: Date.now(), told: false });
		},
		toolEnd(callId: string) {
			tools.delete(callId);
			active = Date.now();
		},
		prompting(value: boolean) {
			prompting = value;
		},
		userInput: reset,
		turnEnd(outcome: string, message?: string) {
			waiting = false;
			error = outcome === "error" ? message || "unknown error" : undefined;
		},
		settled(aborted: boolean) {
			waiting = false;
			tools.clear();
			if (stall === "aborting" && aborted) {
				stall = "continue";
				return;
			}
			if (stall === "aborting") stall = undefined;
			if (aborted || error === undefined) return reset();
			const now = Date.now();
			failure = failure ? { ...failure, message: error } : { since: now, sent: now, count: 0, message: error };
		},
		async tick() {
			const now = Date.now();
			if (now - lastTick > minute) {
				active = now;
				for (const seen of beats.values()) seen.ticks = 0;
			}
			lastTick = now;
			await checkWorkers();
			if (deliver()) return;
			if (ctx.isIdle()) checkIdle(now);
			else checkRun(now);
		},
	};
}
