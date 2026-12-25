import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Backend, Binding, Session } from "./backend.ts";
import { daemon } from "./daemon.ts";
import { PalError } from "./error.ts";
import { hc } from "./hc.ts";
import { mailbox } from "./mailbox.ts";
import { checkCaller, recover, runManaged } from "./recovery.ts";
import { registry, requireCurrent, token, verifyFile } from "./registry.ts";
import { openStore } from "./store.ts";
import { tasks } from "./tasks.ts";

export type { Backend, Binding, Registry, Session, Terminal, Turn } from "./backend.ts";
export { PalError } from "./error.ts";
export interface Policy {
	ack?: "auto" | "manual";
	recovery?: "detect" | "resume" | "continue";
	wakeParent?: boolean;
}

export interface PalOptions {
	profileDir: string;
	backend?: Backend;
	sessionManager?: { getSessionId(): string; getSessionFile(): string | undefined; getLeafId(): string | null };
}
export interface Task extends Required<Policy> {
	taskId: string;
	ownerId: string;
	workerId: string;
	generation: number;
	key: string;
	state: string;
}
export interface Message {
	messageId: string;
	state: string;
	status: string;
	late: boolean;
	workerId: string;
	taskId: string;
	ack: string;
}
const denied = () =>
	new PalError("IDENTITY", "Expected a current HC Pi terminal and matching persisted session in this profile");
function message(row: Record<string, unknown>): Message {
	return {
		messageId: String(row.messageId),
		state: String(row.state),
		status: String(row.status),
		late: row.late === 1,
		workerId: String(row.workerId),
		taskId: String(row.taskId),
		ack: String(row.ack),
	};
}
function diskLeaf(file: string): string | null {
	try {
		const line = readFileSync(file, "utf8").trimEnd().split("\n").at(-1);
		const entry = line && JSON.parse(line);
		if (entry?.type !== "session" && typeof entry?.id === "string" && entry.id) return entry.id;
	} catch {
		throw denied();
	}
	return null;
}

export async function openPal({ profileDir, backend = hc, sessionManager }: PalOptions) {
	const store = await openStore(profileDir);
	const reg = registry(store, backend);
	const address = process.env.HC_TERMINAL_ID;
	function session(): Session {
		const sessionId = sessionManager ? sessionManager.getSessionId() : process.env.PI_SESSION_ID;
		const sessionFile = sessionManager ? sessionManager.getSessionFile() : process.env.PI_SESSION_FILE;
		if (!sessionId || !sessionFile) throw denied();
		return { sessionId, sessionFile };
	}
	async function caller() {
		if (!address || address !== process.env.HC_TERMINAL_ID) throw denied();
		const terminal = await backend.inspect(address);
		const current = session();
		if (terminal?.state !== "live" || terminal.piSession !== current.sessionId) throw denied();
		const file = verifyFile(store.profileDir, current);
		const actor = store.write((db) => {
			const binding = db
				.prepare("SELECT id AS agentId,generation FROM agents WHERE session_id=?")
				.get(current.sessionId) as Binding | undefined;
			if (!binding) throw denied();
			const row = requireCurrent(db, binding);
			checkCaller(db, current.sessionId, binding.generation, !!sessionManager);
			if (row.file !== file || row.address !== address || row.terminal !== token(terminal)) throw denied();
			return { ...binding };
		});
		return { actor, file, work: tasks(store, actor, backend), box: mailbox(store, actor) };
	}
	async function startTask(worker: string, key: string, policy: Policy = {}) {
		const { work, file } = await caller();
		const leaf = sessionManager ? sessionManager.getLeafId() : diskLeaf(file);
		return work.startTask(worker, key, policy, leaf);
	}
	return {
		profileDir: store.profileDir,
		close: store.close,
		...reg,
		async recover(agentId: string, apply = false) {
			return recover(store, backend, agentId, apply, (await caller()).actor);
		},
		async run(sessionId: string, args: string[], intent?: string) {
			return runManaged(store, backend, sessionId, args, intent);
		},
		async daemon(signal: AbortSignal, apply = false) {
			return daemon(store, backend, apply, signal);
		},
		async status() {
			const { actor, work } = await caller();
			return {
				...actor,
				tasks: work.list().map(
					(row): Task => ({
						taskId: String(row.taskId),
						ownerId: String(row.ownerId),
						workerId: String(row.workerId),
						generation: Number(row.generation),
						key: String(row.key),
						state: String(row.state),
						ack: row.ack === "manual" ? "manual" : "auto",
						recovery: row.recovery === "resume" || row.recovery === "continue" ? row.recovery : "detect",
						wakeParent: row.wakeParent === 1,
					}),
				),
			};
		},
		async tree() {
			const { actor, box } = await caller();
			const counts = new Map(box.pendingCounts().map((r) => [String(r.sessionId), Number(r.count)]));
			const ids = store.write((db) => {
				requireCurrent(db, actor);
				return db.prepare("SELECT id,session_id FROM agents ORDER BY rowid").all();
			});
			const agents = [];
			for (const row of ids) {
				const sessionId = String(row.session_id);
				agents.push({ ...(await reg.inspectBinding(String(row.id))), sessionId, pending: counts.get(sessionId) ?? 0 });
			}
			return { agents };
		},
		startTask,
		async startTaskAt(address: string, key: string, policy: Policy = {}, timeout = 60_000) {
			const end = Date.now() + timeout;
			for (;;) {
				const terminal = await backend.inspect(address);
				if (terminal?.state !== "live") throw new PalError("IDENTITY", `Terminal ${address} is not live`);
				const worker = store.write((db) =>
					db
						.prepare(
							"SELECT agent_id AS id FROM bindings WHERE address=? AND json_extract(identity,'$.active')=1 AND json_extract(identity,'$.terminal')=?",
						)
						.get(address, token(terminal)),
				);
				if (worker) return startTask(String(worker.id), key, policy);
				if (Date.now() >= end)
					throw new PalError("IDENTITY", `Pi in ${address} did not register with Pi Agent Link; inspect it`);
				await delay(500);
			}
		},
		async cancel(taskId: string) {
			return (await caller()).work.cancel(taskId);
		},
		async unblock(taskId: string) {
			return (await caller()).work.unblock(taskId);
		},
		async report(taskId: string, key: string, status: "completed" | "blocked", body: string) {
			return (await caller()).work.report(taskId, key, status, body);
		},
		async reportFile(taskId: string | undefined, key: string, status: "completed" | "blocked", path: string) {
			const { work } = await caller();
			return work.reportFile(taskId ?? work.latest(), key, status, path);
		},
		async inbox() {
			return {
				messages: (await caller()).box.list().map(message),
			};
		},
		async read(messageId: string) {
			const row = (await caller()).box.read(messageId);
			return { ...message(row), body: String(row.body) };
		},
		async openMessage(messageId: string) {
			const { box } = await caller();
			const leaf = sessionManager?.getLeafId();
			const row = leaf ? box.open(messageId, leaf) : box.read(messageId);
			return { ...message(row), body: String(row.body) };
		},
		async ack(messageId: string) {
			return (await caller()).box.ack(messageId);
		},
	};
}
