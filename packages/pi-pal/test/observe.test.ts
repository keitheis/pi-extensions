import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	type ExtensionAPI,
	ModelRuntime,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import pal from "../src/index.ts";
import { openStore } from "../src/store.ts";
import { setTestEnv } from "./env.ts";

function fixture(t: TestContext, overrides: Record<string, string> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pal-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	setTestEnv(t, { PI_CODING_AGENT_DIR: dir, HC_TERMINAL_ID: "t1", PATH: `${dir}:${process.env.PATH}`, ...overrides });
	writeFileSync(
		join(dir, "hc"),
		`#!/bin/sh\necho '{"address":"t1","parent":null,"pid":5,"created_ms":1,"state":"live"}'\n`,
		{ mode: 0o700 },
	);
	return dir;
}

test("passive Pi session leaves provider requests, tools and context untouched and records a turn once", async (t) => {
	const dir = fixture(t, { ANTHROPIC_API_KEY: "fake" });
	const runtime = await ModelRuntime.create({ refreshOnCreate: false });
	const model = runtime.getModels("anthropic")[0];
	const requests: string[] = [];
	t.mock.method(runtime, "streamSimple", (_: unknown, context: unknown) => {
		requests.push(JSON.stringify(context, (key, value) => (key === "timestamp" ? 0 : value)));
		const stream = createAssistantMessageEventStream();
		stream.push({
			type: "done",
			reason: "stop",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "private reply" }],
				api: model.api,
				provider: model.provider,
				model: model.id,
				stopReason: "stop",
				timestamp: 123,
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
	async function run(enabled: boolean) {
		const resourceLoader = new DefaultResourceLoader({
			cwd: dir,
			agentDir: dir,
			noExtensions: true,
			noSkills: true,
			noContextFiles: true,
			systemPrompt: "fixed",
			extensionFactories: enabled ? [pal] : [],
		});
		await resourceLoader.reload();
		const sessionManager = SessionManager.create(dir, join(dir, "sessions"));
		const { session } = await createAgentSession({
			cwd: dir,
			agentDir: dir,
			resourceLoader,
			sessionManager,
			modelRuntime: runtime,
			model,
		});
		try {
			await session.bindExtensions({});
			await session.prompt("hello");
			return { tools: session.getActiveToolNames(), requests: requests.splice(0) };
		} finally {
			session.dispose();
		}
	}
	const baseline = await run(false);
	assert.equal(baseline.requests.length, 1);
	assert.deepEqual(await run(true), baseline);
	const db = new DatabaseSync(join(dir, "pi-pal/state.sqlite"), { readOnly: true });
	t.after(() => db.close());
	assert.equal(db.prepare("SELECT outcome FROM turns").get()?.outcome, "completed");
});

test("duplicate events and idle never finish work; missing HC, in-memory sessions and database faults are nonfatal", async (t) => {
	const dir = fixture(t);
	const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
	pal({
		registerCommand() {},
		registerMessageRenderer() {},
		on: (name: string, fn: never) => handlers.set(name, fn),
	} as unknown as ExtensionAPI);
	const warnings: string[] = [];
	const file = join(dir, "sessions", "one.jsonl");
	let sessionFile: string | undefined;
	const ctx = {
		sessionManager: { getSessionId: () => (sessionFile === file ? "one" : "two"), getSessionFile: () => sessionFile },
		ui: { notify: (msg: string) => warnings.push(msg) },
	};
	const emit = (name: string, event = {}) => handlers.get(name)?.(event, ctx);
	delete process.env.HC_TERMINAL_ID;
	sessionFile = file;
	mkdirSync(join(dir, "sessions"));
	writeFileSync(file, '{"type":"session","id":"one"}\n');
	await emit("session_start");
	sessionFile = undefined;
	process.env.HC_TERMINAL_ID = "t1";
	await emit("session_start");
	assert.equal(existsSync(join(dir, "pi-pal")), false);
	sessionFile = file;
	await emit("session_start");
	const db = new DatabaseSync(join(dir, "pi-pal/state.sqlite"), { readOnly: false });
	t.after(() => db.close());
	db.exec(
		`INSERT INTO tasks(id,owner_id,worker_id,generation,key,state) SELECT 'task',id,id,generation,'key','running' FROM agents`,
	);
	const event = { messageEntryId: "answer", message: { timestamp: 123 }, outcome: "error" };
	await emit("turn_end", event);
	await emit("turn_end", event);
	await emit("agent_end");
	await emit("agent_settled", { aborted: false });
	assert.deepEqual(
		db
			.prepare("SELECT entry_id,timestamp,outcome FROM turns")
			.all()
			.map((row) => ({ ...row })),
		[{ entry_id: "answer", timestamp: 123, outcome: "error" }],
	);
	assert.equal(db.prepare("SELECT state FROM tasks").get()?.state, "running");
	db.exec("PRAGMA user_version=99");
	await emit("turn_end", { ...event, messageEntryId: "next" });
	db.exec("PRAGMA user_version=1");
	await emit("session_shutdown", { reason: "new" });
	sessionFile = join(dir, "sessions", "two.jsonl");
	writeFileSync(sessionFile, '{"type":"session","id":"two"}\n');
	await emit("session_start");
	assert.equal(db.prepare("SELECT count(*) AS count FROM agents").get()?.count, 2);
	await emit("session_shutdown");
	assert.match(warnings.join(" "), /incompatible/i);
});

test("a busy database during startup delays the inbox instead of losing it", async (t) => {
	const dir = fixture(t);
	const file = join(dir, "sessions", "one.jsonl");
	mkdirSync(join(dir, "sessions"));
	writeFileSync(file, '{"type":"session","id":"one"}\n');
	(await openStore(dir)).close();
	const db = new DatabaseSync(join(dir, "pi-pal/state.sqlite"));
	t.after(() => db.close());
	const handlers = new Map<string, (event: object, ctx: object) => Promise<void>>();
	const delivered: object[] = [];
	pal({
		registerCommand() {},
		registerMessageRenderer() {},
		getThinkingLevel: () => "off",
		on: (name: string, fn: never) => handlers.set(name, fn),
		appendEntry: (_type: string, data: object) => delivered.push(data),
	} as unknown as ExtensionAPI);
	let locked = false;
	const notifications: string[] = [];
	const ctx = {
		isIdle: () => true,
		sessionManager: {
			getSessionId() {
				if (!locked && db.prepare("SELECT 1 FROM agents").get()) {
					locked = true;
					db.exec("BEGIN IMMEDIATE");
				}
				return "one";
			},
			getSessionFile: () => file,
			getBranch: () => [],
		},
		ui: { notify: (msg: string) => notifications.push(msg) },
	};
	await handlers.get("session_start")?.({}, ctx);
	assert.ok(db.isTransaction);
	db.exec("ROLLBACK");
	assert.deepEqual(notifications, []);
	db.exec(`INSERT INTO tasks(id,owner_id,worker_id,generation,key,state) SELECT 'task',id,id,generation,'key','completed' FROM agents;
 INSERT INTO reports(id,task_id,worker_id,key,status,body) SELECT 'report','task',id,'key','completed','done' FROM agents;
 INSERT INTO messages(id,report_id,recipient_id) SELECT 'mail','report',id FROM agents`);
	await handlers.get("agent_settled")?.({ aborted: false }, ctx);
	await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
	assert.deepEqual(delivered, [
		{ messageId: "mail", recipient: db.prepare("SELECT id FROM agents").get()?.id, sessionId: "one" },
	]);
});
