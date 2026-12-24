import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Binding, Terminal } from "../src/backend.ts";
import { mailbox } from "../src/mailbox.ts";
import { receiver } from "../src/receiver.ts";
import { registry } from "../src/registry.ts";
import { openStore } from "../src/store.ts";
import { tasks } from "../src/tasks.ts";

export async function pair(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "pair-"));
	mkdirSync(join(dir, "sessions"));
	const store = await openStore(dir);
	t.after(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const terminals = new Map<string, Terminal>();
	const backend = {
		inspect: async (address: string) => terminals.get(address),
		list: async () => [...terminals.values()],
	};
	const reg = registry(store, backend);
	const file = (id: string) => join(store.profileDir, "sessions", id);
	async function bind(id: string, address: string, parent?: string) {
		terminals.set(address, { address, parent, pid: 5, created: 1, state: "live" });
		const sessionFile = file(id);
		if (!existsSync(sessionFile)) writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id })}\n`);
		return reg.bind({ sessionId: id, sessionFile, startedAt: 1 }, address);
	}
	const owner = await bind("owner", "t1");
	const worker = await bind("worker", "t2", "t1");
	const branch: SessionEntry[] = [];
	const leaf = () => branch.at(-1)?.id ?? null;
	function append(id: string, fields: object = {}, flush = true) {
		const entry = { id, parentId: leaf(), type: "message", message: { role: "assistant" }, ...fields } as SessionEntry;
		branch.push(entry);
		if (flush) appendFileSync(file("owner"), `${JSON.stringify(entry)}\n`);
	}
	append("root");
	const state = { idle: true, flush: true, requests: [] as string[], notifications: [] as string[] };
	const ctx = {
		isIdle: () => state.idle,
		sessionManager: {
			getBranch: () => branch,
			getLeafId: leaf,
			getSessionId: () => "owner",
			getSessionFile: () => file("owner"),
		},
		ui: { notify: (s: string) => state.notifications.push(s) },
	} as unknown as ExtensionContext;
	const pi = {
		appendEntry: (customType: string, data: object) =>
			append(crypto.randomUUID(), { type: "custom", customType, data }, state.flush),
		sendMessage: (msg: { details: { messageId: string } }, opts: { triggerTurn: boolean }) => {
			if (opts.triggerTurn) state.requests.push(msg.details.messageId);
			append(crypto.randomUUID(), { type: "custom_message", ...msg }, state.flush);
		},
	} as unknown as ExtensionAPI;
	const receive = (mode: "manual" | "resume" | "continue" = "manual", binding: Binding = owner) =>
		receiver(store, binding, pi, ctx, mode);
	function turn(
		r: ReturnType<typeof receive>,
		id: string,
		outcome: "completed" | "error" = "completed",
		aborted = false,
	) {
		r.turnStart();
		append(id);
		r.turnEnd(id, outcome);
		r.settled(aborted);
	}
	const parent = tasks(store, owner, backend);
	const child = tasks(store, worker, backend);
	const inbox = mailbox(store, owner);
	const start = async (key: string, policy = {}) =>
		(await parent.startTask(worker.agentId, key, policy, leaf())).taskId;
	return {
		reg,
		backend,
		terminals,
		bind,
		owner,
		worker,
		store,
		parent,
		child,
		inbox,
		receive,
		branch,
		append,
		turn,
		state,
		ctx,
		start,
		file,
	};
}
