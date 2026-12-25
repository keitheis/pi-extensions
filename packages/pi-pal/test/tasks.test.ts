import assert from "node:assert/strict";
import { test } from "node:test";
import { tasks } from "../src/tasks.ts";
import { pair } from "./pair.ts";

test("assignment and report retries stay idempotent across unblock, cancellation and replacement", async (t) => {
	const { parent, child, start, inbox } = await pair(t);
	const [task, duplicate] = await Promise.all([start("one"), start("one")]);
	assert.equal(duplicate, task);
	assert.equal(await start("one"), task);
	await assert.rejects(start("one", { wakeParent: true }), { code: "CONFLICT" });
	await assert.rejects(start("another"), { code: "CONFLICT" });
	const blocked = await child.report(task, "first", "blocked", "help");
	await parent.unblock(task);
	assert.deepEqual(await child.report(task, "first", "blocked", "help"), blocked);
	await assert.rejects(child.report(task, "first", "blocked", "changed"), { code: "CONFLICT" });
	await assert.rejects(child.report(task, "first", "completed", "help"), { code: "CONFLICT" });
	const done = await child.report(task, "done", "completed", "ok");
	await assert.rejects(parent.cancel(task), { code: "CONFLICT" });
	const next = await start("another");
	await parent.cancel(next);
	assert.equal((await child.report(next, "done", "completed", "late")).late, true);
	assert.equal((await child.report(task, "again", "completed", "late")).late, true);
	assert.deepEqual(await child.report(task, "done", "completed", "ok"), done);
	assert.equal(inbox.list().length, 4);
	assert.equal(parent.list().find((x) => x.taskId === next)?.state, "cancelled");
});

test("a reopened worker keeps its assignment only under the same owner", async (t) => {
	const { reg, worker, bind, start, child, parent, store, backend } = await pair(t);
	const next = await start("two");
	await reg.unbind(worker);
	const stranger = await bind("stranger", "t9");
	const moved = await bind("worker", "t8", "t9");
	assert.ok(stranger);
	await assert.rejects(tasks(store, moved, backend).report(next, "new", "completed", "forged"), {
		code: "IDENTITY",
	});
	await reg.unbind(moved);
	const replacement = await bind("worker", "t3", "t1");
	assert.equal((await child.report(next, "old", "completed", "stale")).late, true);
	assert.equal(parent.list().find((x) => x.taskId === next)?.state, "running");
	assert.equal((await tasks(store, replacement, backend).report(next, "new", "completed", "done")).late, false);
});

test("roles, terminal incarnation and atomic rollback on message failure", async (t) => {
	const { parent, child, worker, owner, store, start, inbox, terminals } = await pair(t);
	await assert.rejects(child.startTask(owner.agentId, "wrong"), { code: "IDENTITY" });
	const task = await start("one");
	await assert.rejects(child.cancel(task), { code: "IDENTITY" });
	await assert.rejects(parent.report(task, "x", "completed", "forged"), { code: "IDENTITY" });
	store.write((db) => db.exec("CREATE TRIGGER fault BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'full'); END"));
	await assert.rejects(child.report(task, "x", "completed", "lost"), { code: "STORAGE" });
	assert.equal(parent.list()[0].state, "running");
	assert.equal(inbox.list().length, 0);
	store.write((db) => db.exec("DROP TRIGGER fault"));
	await child.report(task, "x", "completed", "replacement");
	const terminal = terminals.get("t2");
	assert.ok(terminal);
	terminal.piSession = null;
	await assert.rejects(parent.startTask(worker.agentId, "shell"), { code: "IDENTITY" });
	terminal.piSession = "worker";
	terminal.created++;
	await assert.rejects(parent.startTask(worker.agentId, "stale"), { code: "IDENTITY" });
});
