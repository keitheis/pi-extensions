import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { openPal } from "../src/api.ts";
import extension from "../src/index.ts";
import { setTestEnv } from "./env.ts";
import { pair } from "./pair.ts";

async function setup(t: TestContext) {
	const p = await pair(t),
		dir = p.store.profileDir;
	writeFileSync(
		join(dir, "hc"),
		`#!/usr/bin/env node
const address=process.argv[3], id=address==='t1'?'owner':'worker';
console.log(JSON.stringify({address,created_ms:1,pid:5,parent:address==='t2'?'t1':null,state:'live',status:{app:process.env.APP||'pi'},labels:{'pi.session':id}}))`,
		{ mode: 0o700 },
	);
	const env = {
		PATH: `${dir}:${process.env.PATH}`,
		PI_CODING_AGENT_DIR: dir,
		HC_TERMINAL_ID: "t1",
		PI_SESSION_ID: "owner",
		PI_SESSION_FILE: p.file("owner"),
	};
	const child = { HC_TERMINAL_ID: "t2", PI_SESSION_ID: "worker", PI_SESSION_FILE: p.file("worker") };
	function cli(args: string[], overrides: NodeJS.ProcessEnv = {}, code = 0) {
		const result = spawnSync(
			process.execPath,
			[
				"--eval",
				`import {main} from './src/cli.ts';process.exitCode=await main(process.argv.slice(1))`,
				"--",
				...args,
				"--json",
			],
			{ env: { ...process.env, ...env, ...overrides }, encoding: "utf8" },
		);
		assert.equal(result.status, code, result.stderr + result.stdout);
		assert.equal(result.stderr, "");
		return JSON.parse(result.stdout);
	}
	setTestEnv(t, env);
	const api = await openPal({ profileDir: dir });
	t.after(() => api.close());
	return { ...p, cli, api, childEnv: child, dir };
}

test("CLI, API and /pal share assignments, reports, opens and receipts", async (t) => {
	const { api, cli, worker, owner, childEnv, dir, receive, state, turn, ctx } = await setup(t);
	const { taskId } = cli(["task", "start", "--agent", worker.agentId, "--key", "a", "--wake-parent"]);
	assert.deepEqual(await api.startTask(worker.agentId, "a", { wakeParent: true }), { taskId });
	await assert.rejects(api.startTask(worker.agentId, "a"), { code: "CONFLICT" });
	assert.equal(cli(["status"], childEnv).tasks[0].taskId, taskId);
	assert.equal((await api.status()).tasks[0].wakeParent, true);
	const path = join(dir, "report with spaces"),
		marker = join(dir, "never"),
		body = `$(touch ${marker})\n\x1b[2J`;
	writeFileSync(path, body);
	const report = ["report", "--task", taskId, "--key", "done", "--status", "completed", "--file", path];
	const { messageId } = cli(report, childEnv);
	receive().scan();
	assert.deepEqual(state.requests, [messageId]);
	assert.equal((await api.read(messageId)).body, body);
	assert.equal(cli(["tree"]).agents.find((a: { agentId: string }) => a.agentId === owner.agentId).pending, 1);
	await api.ack(messageId);
	assert.equal(cli(["inbox"]).messages[0].state, "acknowledged");
	const next = await api.startTask(worker.agentId, "b");
	report[2] = next.taskId;
	const second = cli(report, childEnv);
	const r = receive();
	r.scan();
	let run: ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined;
	extension({
		on: () => () => {},
		registerMessageRenderer() {},
		registerCommand(name, command) {
			if (name === "pal") run = command.handler;
		},
	} satisfies Pick<ExtensionAPI, "on" | "registerCommand" | "registerMessageRenderer"> as unknown as ExtensionAPI);
	assert.ok(run);
	await run(`inbox open ${second.messageId}`, ctx as ExtensionCommandContext);
	assert.match(state.notifications.at(-1) ?? "", /touch/);
	assert.ok(!state.notifications.at(-1)?.includes("\x1b"));
	turn(r, "after");
	assert.equal((await api.read(second.messageId)).state, "acknowledged");
	assert.ok(!existsSync(marker));
});

test("tree retains inactive agents without probing their old HC addresses", async (t) => {
	const { dir, reg, worker, backend, terminals } = await setup(t);
	await reg.unbind(worker);
	const owner = terminals.get("t1");
	assert.ok(owner);
	owner.piSession = "owner";
	const inspect = t.mock.method(backend, "inspect");
	const api = await openPal({ profileDir: dir, backend });
	t.after(() => api.close());
	const { agents } = await api.tree();
	assert.equal(agents.find((a) => a.agentId === worker.agentId)?.state, "unknown");
	assert.ok(!inspect.mock.calls.some((call) => call.arguments[0] === "t2"));
});

test("CLI rejects invalid options, stale shell and cross-profile callers, and unsafe files", async (t) => {
	const { cli, childEnv, start, dir, api } = await setup(t);
	const taskId = await start("file");
	const path = join(dir, "oversize");
	writeFileSync(path, Buffer.alloc(262145));
	const args = ["report", "--task", taskId, "--key", "done", "--status", "completed", "--file", path];
	assert.equal(cli([...args, "--wake-parent"], childEnv, 2).code, "USAGE");
	assert.equal(cli(args, childEnv, 1).code, "STORAGE");
	writeFileSync(path, "blocked by identity");
	assert.equal(cli(args, { ...childEnv, APP: "shell" }, 1).code, "IDENTITY");
	const other = await pair(t);
	for (const bad of [
		{ PI_SESSION_ID: "worker" },
		{ PI_CODING_AGENT_DIR: other.store.profileDir },
		{ PI_SESSION_FILE: other.file("owner") },
	])
		assert.equal(cli(["status"], bad, 1).code, "IDENTITY");
	assert.equal((await api.status()).tasks[0].state, "running");
});

test("task start by terminal waits for registration and report defaults to the active, then latest, task", async (t) => {
	const { reg, worker, bind, store, cli, childEnv, dir, terminals, backend } = await setup(t);
	const owner = terminals.get("t1");
	assert.ok(owner);
	owner.piSession = "owner";
	const api = await openPal({ profileDir: dir, backend });
	t.after(() => api.close());
	const path = join(dir, "report");
	writeFileSync(path, "done");
	const report = ["report", "--key", "done", "--status", "completed", "--file", path];
	assert.equal(cli(report, childEnv, 1).code, "IDENTITY");
	await reg.unbind(worker);
	await assert.rejects(api.startTaskAt("t2", "a", {}, 0), /did not register/);
	const pending = api.startTaskAt("t2", "a");
	await bind("worker", "t2", "t1");
	const { taskId } = await pending;
	const first = cli(report, childEnv);
	assert.deepEqual(cli(report, childEnv), first);
	const row = store.write((db) => db.prepare("SELECT task_id,late FROM reports").get());
	assert.deepEqual({ ...row }, { task_id: taskId, late: 0 });
	const start = ["task", "start", "--key", "b"];
	cli(start, {}, 2);
	cli([...start, "--agent", worker.agentId, "--terminal", "t2"], {}, 2);
	await assert.rejects(api.startTaskAt("t7", "c"), /not live/);
});
