import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionAPI,
	type ExtensionContext,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import { hc } from "../src/hc.ts";
import pal from "../src/index.ts";
import { tasks } from "../src/tasks.ts";
import { watch } from "../src/watch.ts";
import { pair } from "./pair.ts";

async function setup(t: TestContext) {
	const p = await pair(t);
	t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
	function side(actor: typeof p.owner) {
		const state = { idle: true, sent: [] as string[], woke: [] as string[], notices: [] as string[], aborts: 0 };
		const ctx = {
			isIdle: () => state.idle,
			hasPendingMessages: () => false,
			abort: () => state.aborts++,
			sessionManager: p.ctx.sessionManager,
			ui: { notify: (text: string) => state.notices.push(text) },
		} as unknown as ExtensionContext;
		const pi = {
			sendUserMessage: (text: string) => state.sent.push(text),
			sendMessage: (message: { content: string }) => state.woke.push(message.content),
		} as unknown as ExtensionAPI;
		return { state, w: watch(p.store, actor, p.backend, pi, ctx) };
	}
	async function pass(minutes: number, ...sides: { w: ReturnType<typeof watch> }[]) {
		for (let n = 0; n < minutes * 4; n++) {
			t.mock.timers.tick(15_000);
			for (const { w } of sides) await w.tick();
		}
	}
	return { ...p, worker: side(p.worker), owner: side(p.owner), pass };
}
const fail = (w: ReturnType<typeof watch>, message = "529 overloaded") => {
	w.turnEnd("error", message);
	w.settled(false);
};

test("API errors retry after 3 then every 15 minutes, only with an assigned task, until success or user input", async (t) => {
	const { worker, start, pass } = await setup(t);
	const { w, state } = worker;
	fail(w);
	await pass(10, worker);
	assert.equal(state.sent.length, 0);
	await start("job");
	await pass(1, worker);
	assert.equal(state.sent.length, 1);
	assert.match(state.sent[0], /529 overloaded/);
	fail(w);
	await pass(14, worker);
	assert.equal(state.sent.length, 1);
	await pass(1, worker);
	assert.equal(state.sent.length, 2);
	for (const clear of [
		() => w.userInput(),
		() => w.settled(true),
		() => {
			w.turnEnd("completed");
			w.settled(false);
		},
	]) {
		fail(w);
		clear();
		await pass(20, worker);
		assert.equal(state.sent.length, 2);
	}
});

test("login errors retry once and transient errors stop after 3 days, then the parent is told", async (t) => {
	const { worker, owner, start, pass } = await setup(t);
	await start("job", { wakeParent: true });
	fail(worker.w, "Not logged in");
	await pass(3, worker);
	fail(worker.w, "Not logged in");
	await pass(60, worker);
	assert.equal(worker.state.sent.length, 1);
	owner.state.idle = false;
	await pass(1, owner);
	assert.deepEqual(owner.state.woke, []);
	owner.state.idle = true;
	await pass(1, owner);
	assert.equal(owner.state.woke.length, 1);
	assert.match(owner.state.woke[0], /job.*terminal t2.*Not logged in/);
	fail(worker.w);
	await pass(73 * 60, worker);
	assert.equal(worker.state.sent.length, 1 + 12 + 6 + 66);
	await pass(1, owner);
	assert.equal(owner.state.woke.length, 2);
});

test("a dispatching parent retries, and stops being covered once its workers are done", async (t) => {
	const { owner, child, start, pass } = await setup(t);
	const task = await start("job");
	fail(owner.w);
	await pass(3, owner);
	assert.equal(owner.state.sent.length, 1);
	await child.report(task, "done", "completed", "ok");
	fail(owner.w);
	await pass(60, owner);
	assert.equal(owner.state.sent.length, 1);
});

test("a silent model request is aborted and continued twice; streams, tools, prompts and sleep are not stalls", async (t) => {
	const { worker, owner, start, pass } = await setup(t);
	const { w, state } = worker;
	await start("job");
	state.idle = false;
	w.turnStart();
	await pass(4, worker);
	w.activity();
	await pass(4, worker);
	t.mock.timers.tick(3_600_000);
	await pass(4, worker);
	assert.equal(state.aborts, 0);
	w.activity(true);
	w.toolStart("a", "bash");
	w.prompting(true);
	await pass(40, worker);
	w.prompting(false);
	await pass(29, worker);
	assert.equal(state.notices.length, 0);
	await pass(5, worker);
	assert.equal(state.notices.length, 1);
	assert.match(state.notices[0], /bash has run for 30 min/);
	w.toolEnd("a");
	for (let n = 1; n <= 2; n++) {
		w.turnStart();
		await pass(5, worker);
		assert.equal(state.aborts, n);
		w.turnEnd("aborted");
		w.settled(true);
		state.idle = true;
		await pass(1, worker);
		assert.equal(state.sent.length, n);
		state.idle = false;
	}
	w.turnStart();
	await pass(20, worker);
	assert.equal(state.aborts, 2);
	assert.equal(state.notices.length, 2);
	await pass(1, owner);
	assert.equal(owner.state.notices.length, 2);
	assert.deepEqual(owner.state.woke, []);
});

test("the parent reports a live worker whose heartbeat stopped, once, but not after its own sleep", async (t) => {
	const { worker, owner, start, pass, terminals } = await setup(t);
	await start("job");
	await pass(5, worker, owner);
	assert.equal(owner.state.notices.length, 0);
	await pass(2, owner);
	t.mock.timers.tick(3_600_000);
	await pass(2, owner);
	assert.equal(owner.state.notices.length, 0);
	await pass(5, owner);
	assert.equal(owner.state.notices.length, 1);
	assert.match(owner.state.notices[0], /may be frozen/);
	await pass(1, worker, owner);
	const terminal = terminals.get("t2");
	assert.ok(terminal);
	terminal.state = "finished";
	await pass(10, owner);
	assert.equal(owner.state.notices.length, 1);
});

test("real Pi session: a hung request is aborted and continued, and a failed one is retried", async (t) => {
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
	const replies = ["hang", "error", "ok"];
	const requests: string[] = [];
	t.mock.method(runtime, "streamSimple", (_: unknown, context: unknown, options?: { signal?: AbortSignal }) => {
		requests.push(JSON.stringify(context));
		const reply = replies.shift() ?? "ok";
		const stream = createAssistantMessageEventStream();
		const message = (stopReason: "stop" | "error" | "aborted") => ({
			role: "assistant" as const,
			content: [{ type: "text" as const, text: "noted" }],
			api: model.api,
			provider: model.provider,
			model: model.id,
			stopReason,
			errorMessage: stopReason === "error" ? "status 400 broken" : undefined,
			timestamp: Date.now(),
			usage: {
				input: 1,
				output: 1,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 2,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
		});
		if (reply === "ok") stream.push({ type: "done", reason: "stop", message: message("stop") });
		else if (reply === "error") stream.push({ type: "error", reason: "error", error: message("error") });
		else
			options?.signal?.addEventListener("abort", () =>
				stream.push({ type: "error", reason: "aborted", error: message("aborted") }),
			);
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
	const parent = await bind("lead", "t3");
	await bind("placeholder", "t4", "t3").then((binding) => reg.unbind(binding));
	const worker = await reg.bind({ sessionFile, sessionId: sessionManager.getSessionId(), startedAt: 1 }, "t4");
	await tasks(store, parent, backend).startTask(worker.agentId, "job");
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
	await session.bindExtensions({});
	const running = session.prompt("start");
	async function until(count: number) {
		for (let n = 0; n < 60 && requests.length < count; n++) {
			t.mock.timers.tick(15_000);
			await sleep(20);
		}
		assert.equal(requests.length, count);
	}
	await until(2);
	await running;
	assert.match(requests[1], /stalled with no output/);
	await until(3);
	assert.match(requests[2], /failed with an API error \(status 400 broken\)/);
	await session.waitForIdle();
	for (let n = 0; n < 80; n++) {
		t.mock.timers.tick(15_000);
		await sleep(1);
	}
	assert.equal(requests.length, 3);
});
