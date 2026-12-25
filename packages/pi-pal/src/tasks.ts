import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { Policy } from "./api.ts";
import type { Backend, Binding } from "./backend.ts";
import { PalError } from "./error.ts";
import { requireManaged } from "./recovery.ts";
import { requireCurrent, token } from "./registry.ts";
import type { Store } from "./store.ts";

export type { Policy } from "./api.ts";

type Status = "blocked" | "completed";
const limit = 256 * 1024;
const denied = () => new PalError("IDENTITY", "Cannot verify assignment or caller");
const conflict = () => new PalError("CONFLICT", "Task state, key or policy conflicts");
function snapshot(path: string) {
	try {
		const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size > limit) throw conflict();
			const data = Buffer.alloc(limit + 1);
			let size = 0;
			while (size <= limit) {
				const n = readSync(fd, data, size, data.length - size, null);
				if (!n) break;
				size += n;
			}
			if (size > limit) throw conflict();
			return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data.subarray(0, size));
		} finally {
			closeSync(fd);
		}
	} catch (error) {
		throw new PalError("STORAGE", "Expected a readable UTF-8 regular report file up to 256 KiB", error);
	}
}

export function tasks(store: Store, actor: Binding, backend: Backend) {
	const id = actor.agentId;
	function owned(db: DatabaseSync, taskId: string) {
		requireCurrent(db, actor);
		const row = db.prepare("SELECT * FROM tasks WHERE id=? AND owner_id=?").get(taskId, id);
		if (!row) throw denied();
		return row;
	}
	async function report(taskId: string, key: string, status: Status, body: string) {
		if (
			!key ||
			!["blocked", "completed"].includes(status) ||
			typeof body !== "string" ||
			Buffer.byteLength(body) > limit ||
			body.includes("\0") ||
			!body.isWellFormed()
		)
			throw conflict();
		return store.write((db) => {
			const task = db
				.prepare(
					`SELECT t.*,a.generation AS original,w.generation AS current FROM tasks t JOIN agents w ON w.id=t.worker_id LEFT JOIN assignments a ON a.task_id=t.id WHERE t.id=? AND t.worker_id=?`,
				)
				.get(taskId, id);
			if (!task || (task.generation !== actor.generation && task.original !== actor.generation)) throw denied();
			const prior = db
				.prepare(
					`SELECT m.id,r.status,r.body,r.late FROM reports r JOIN messages m ON m.report_id=r.id WHERE r.worker_id=? AND r.task_id=? AND r.key=?`,
				)
				.get(id, taskId, key);
			if (prior) {
				if (prior.status !== status || prior.body !== body) throw conflict();
				return { messageId: String(prior.id), late: !!prior.late };
			}
			const late =
				task.state === "completed" ||
				task.state === "cancelled" ||
				task.generation !== actor.generation ||
				task.current !== actor.generation;
			if (!late) {
				if (task.state !== "running" && !(task.state === "interrupted" && status === "completed")) throw conflict();
				db.prepare("UPDATE tasks SET state=? WHERE id=?").run(status, taskId);
			}
			const reportId = randomUUID(),
				messageId = randomUUID();
			db.prepare("INSERT INTO reports(id,task_id,worker_id,key,status,body,late) VALUES(?,?,?,?,?,?,?)").run(
				reportId,
				taskId,
				id,
				key,
				status,
				body,
				Number(late),
			);
			db.prepare("INSERT INTO messages(id,report_id,recipient_id) VALUES(?,?,?)").run(
				messageId,
				reportId,
				task.owner_id,
			);
			return { messageId, late };
		});
	}
	return {
		latest() {
			const task = store.write((db) => {
				requireCurrent(db, actor);
				return db
					.prepare(
						"SELECT id FROM tasks WHERE worker_id=? ORDER BY state IN ('running','blocked','interrupted') DESC,rowid DESC LIMIT 1",
					)
					.get(id);
			});
			if (!task) throw new PalError("IDENTITY", "No task is assigned to this session yet");
			return String(task.id);
		},
		async startTask(worker: string, key: string, policy: Policy = {}, ownerLeaf?: string | null) {
			const { ack = "auto", recovery = "detect", wakeParent = false } = policy;
			if (
				!key ||
				!["auto", "manual"].includes(ack) ||
				!["detect", "resume", "continue"].includes(recovery) ||
				typeof wakeParent !== "boolean"
			)
				throw conflict();
			function prior(db: DatabaseSync) {
				requireCurrent(db, actor);
				const task = db.prepare("SELECT * FROM tasks WHERE owner_id=? AND key=?").get(id, key);
				if (!task) return;
				if (
					task.worker_id !== worker ||
					task.ack !== ack ||
					task.recovery !== recovery ||
					task.wake_parent !== Number(wakeParent)
				)
					throw conflict();
				return { taskId: String(task.id) };
			}
			const existing = store.write(prior);
			if (existing) return existing;
			const target = store.write((db) => db.prepare("SELECT generation FROM agents WHERE id=?").get(worker));
			if (!target) throw denied();
			const binding = { agentId: worker, generation: Number(target.generation) };
			const [parent, child] = store.write((db) => [requireCurrent(db, actor), requireCurrent(db, binding)]);
			const [p, c] = await Promise.all([backend.inspect(parent.address), backend.inspect(child.address)]);
			if (
				!p ||
				!c ||
				p.state !== "live" ||
				c.state !== "live" ||
				(p.piSession !== undefined && p.piSession !== parent.sessionId) ||
				(c.piSession !== undefined && c.piSession !== child.sessionId) ||
				token(p) !== parent.terminal ||
				token(c) !== child.terminal ||
				c.parent !== parent.address ||
				child.parentId !== id ||
				parent.startedAt > c.created
			)
				throw denied();
			return store.write((db) => {
				const retry = prior(db);
				if (retry) return retry;
				requireCurrent(db, binding);
				if (recovery !== "detect") {
					requireManaged(db, child.sessionId, binding.generation, p, c, store.profileDir);
					if (c.piSession !== child.sessionId || p.piSession !== parent.sessionId) throw denied();
				}
				if (
					db
						.prepare("SELECT 1 FROM tasks WHERE worker_id=? AND state IN ('running','blocked','interrupted')")
						.get(worker)
				)
					throw conflict();
				const taskId = randomUUID();
				const entry = db
					.prepare("SELECT entry_id FROM turns WHERE session_id=? ORDER BY rowid DESC LIMIT 1")
					.get(child.sessionId);
				db.prepare(
					`INSERT INTO tasks(id,owner_id,worker_id,generation,key,start_entry,state,ack,recovery,wake_parent) VALUES(?,?,?,?,?,?,'running',?,?,?)`,
				).run(taskId, id, worker, binding.generation, key, entry?.entry_id ?? null, ack, recovery, Number(wakeParent));
				db.prepare("INSERT INTO assignments(task_id,owner_leaf,generation) VALUES(?,?,?)").run(
					taskId,
					ownerLeaf ?? null,
					binding.generation,
				);
				return { taskId };
			});
		},
		report,
		async reportFile(taskId: string, key: string, status: Status, path: string) {
			return report(taskId, key, status, snapshot(path));
		},
		async cancel(taskId: string) {
			return store.write((db) => {
				if (owned(db, taskId).state === "completed") throw conflict();
				db.prepare("UPDATE tasks SET state='cancelled' WHERE id=?").run(taskId);
				return { state: "cancelled" };
			});
		},
		async unblock(taskId: string) {
			return store.write((db) => {
				const task = owned(db, taskId);
				if (task.state !== "blocked") throw conflict();
				requireCurrent(db, { agentId: String(task.worker_id), generation: Number(task.generation) });
				db.prepare("UPDATE tasks SET state='running' WHERE id=?").run(taskId);
				return { state: "running" };
			});
		},
		list() {
			return store.write((db) => {
				requireCurrent(db, actor);
				return db
					.prepare(
						"SELECT id AS taskId,owner_id AS ownerId,worker_id AS workerId,generation,key,state,ack,recovery,wake_parent AS wakeParent FROM tasks WHERE owner_id=? OR worker_id=? ORDER BY rowid",
					)
					.all(id, id);
			});
		},
	};
}
