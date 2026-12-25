import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { hc } from "../src/hc.ts";
import pal from "../src/index.ts";
import { mailbox } from "../src/mailbox.ts";
import { tasks } from "../src/tasks.ts";
import { pair } from "./pair.ts";

test("Pi reload catches up offline reports with 0, 1, 0 provider calls and no default context injection", async (t) => {
	const { store, reg, backend, bind } = await pair(t);
	const dir = store.profileDir;
	const previous = { ...process.env };
	t.after(() => {
		process.env = previous;
	});
	Object.assign(process.env, { PI_CODING_AGENT_DIR: dir, HC_TERMINAL_ID: "t4", ANTHROPIC_API_KEY: "fake" });
	t.mock.method(hc, "inspect", backend.inspect);
	t.mock.method(hc, "label", async () => {});
	const runtime = await ModelRuntime.create({ refreshOnCreate: false });
	const model = runtime.getModels("anthropic")[0];
	const requests: string[] = [];
	t.mock.method(runtime, "streamSimple", (_: unknown, context: unknown) => {
		requests.push(JSON.stringify(context));
		const stream = createAssistantMessageEventStream();
		stream.push({
			type: "done",
			reason: "stop",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "noted" }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "stop",
				timestamp: Date.now(),
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
			},
		});
		return stream;
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		noExtensions: true,
		noSkills: true,
		noContextFiles: true,
		extensionFactories: [pal],
	});
	await resourceLoader.reload();
	const sessionManager = SessionManager.create(dir, join(dir, "sessions"));
	sessionManager.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
	const sessionFile = sessionManager.getSessionFile();
	assert.ok(sessionFile);
	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		resourceLoader,
		sessionManager,
		modelRuntime: runtime,
		model,
	});
	t.after(() => session.dispose());
	const parent = await bind("placeholder", "t4");
	await reg.unbind(parent);
	const owner = await reg.bind({ sessionFile, sessionId: sessionManager.getSessionId(), startedAt: 1 }, "t4");
	const worker = await bind("sdk-active", "t6", "t4");
	const counts = [];
	for (const key of ["first", "wake", "last"]) {
		const { taskId } = await tasks(store, owner, backend).startTask(
			worker.agentId,
			key,
			key === "wake" ? { wakeParent: true } : {},
			sessionManager.getLeafId(),
		);
		const { messageId } = await tasks(store, worker, backend).report(taskId, "attempt", "completed", `body-${key}`);
		const before = requests.length;
		if (key === "first") await session.bindExtensions({});
		else await session.reload();
		if (key === "wake") await session.prompt("initial user prompt");
		await session.waitForIdle();
		counts.push(requests.length - before - Number(key === "wake"));
		assert.equal(mailbox(store, owner).read(messageId).state, key === "wake" ? "acknowledged" : "delivered");
	}
	assert.deepEqual(counts, [0, 1, 0]);
	assert.match(requests[0], /initial user prompt/);
	assert.doesNotMatch(requests[0], /body-wake/);
	assert.match(requests[1], /body-wake/);
	assert.doesNotMatch(requests.join(""), /body-first/);
});

test("per-task opt in only, busy deferral, independent blocked/completed wakes, manual ACK", async (t) => {
	const { start, child, parent, receive, state, inbox, turn } = await pair(t);
	const r = receive();
	await child.report(await start("default"), "1", "completed", '{"wakeParent":true}');
	r.scan();
	assert.deepEqual(state.requests, []);
	const task = await start("wake", { wakeParent: true, ack: "manual" });
	const first = await child.report(task, "1", "blocked", "problem");
	state.idle = false;
	r.scan();
	assert.equal(inbox.read(first.messageId).state, "pending");
	state.idle = true;
	r.scan();
	receive().scan();
	assert.deepEqual(state.requests, [first.messageId]);
	turn(r, "ok");
	assert.equal(inbox.read(first.messageId).state, "delivered");
	await parent.unblock(task);
	const second = await child.report(task, "2", "completed", "fixed");
	r.scan();
	assert.deepEqual(state.requests, [first.messageId, second.messageId]);
	for (let i = 0; i < 2; i++) assert.equal(inbox.ack(first.messageId).state, "acknowledged");
});

test("auto ACK needs explicit open before a successful, settled descendant turn, not idle or old activity", async (t) => {
	const { start, child, receive, inbox, append, turn, branch } = await pair(t);
	const { messageId } = await child.report(await start("normal"), "1", "completed", "report");
	const r = receive();
	r.scan();
	r.settled(false);
	const pending = () => assert.equal(inbox.read(messageId).state, "delivered");
	pending();
	r.turnStart();
	append("old");
	inbox.open(messageId, "old");
	r.turnEnd("old", "completed");
	r.settled(false);
	pending();
	for (const [id, outcome] of [
		["error", "error"],
		["abort", "completed"],
	] as const) {
		turn(r, id, outcome, id === "abort");
		pending();
	}
	const original = branch.splice(1);
	append("other");
	turn(r, "away");
	pending();
	branch.splice(1, 2, ...original);
	r.turnStart();
	append("new");
	r.turnEnd("new", "completed");
	pending();
	r.settled(false);
	assert.equal(inbox.read(messageId).state, "acknowledged");
});

for (const mode of ["manual", "resume", "continue"] as const)
	test(`offline wake on ${mode}`, async (t) => {
		const { start, child, reg, owner, bind, receive, state, turn, store } = await pair(t);
		const task = await start("offline", { wakeParent: true });
		await reg.unbind(owner);
		const { messageId } = await child.report(task, "1", "completed", "done");
		const current = await bind("owner", "t4");
		const r = receive(mode, current);
		r.scan();
		receive("manual", current).scan();
		assert.deepEqual(state.requests, mode === "manual" ? [messageId] : []);
		turn(r, "answer");
		assert.equal(mailbox(store, current).read(messageId).state, mode === "manual" ? "acknowledged" : "delivered");
	});

test("cancelled, late, legacy and branch-divergent messages cannot wake", async (t) => {
	const { start, parent, child, receive, branch, state, append, inbox, store } = await pair(t);
	const task = await start("cancel", { wakeParent: true });
	await child.report(task, "1", "blocked", "blocked");
	await parent.cancel(task);
	await child.report(task, "2", "completed", "late");
	const legacy = await start("legacy");
	await child.report(legacy, "1", "completed", "done");
	store.write((db) => db.prepare("DELETE FROM assignments WHERE task_id=?").run(legacy));
	receive().scan();
	assert.equal(state.notifications.length, 3);
	const { messageId } = await child.report(await start("branch", { wakeParent: true }), "1", "completed", "done");
	branch.length = 0;
	receive().scan();
	append("other");
	receive().scan();
	assert.equal(inbox.read(messageId).state, "pending");
	assert.deepEqual(state.requests, []);
});
