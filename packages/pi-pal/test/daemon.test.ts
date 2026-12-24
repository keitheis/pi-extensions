import assert from "node:assert/strict";
import { test } from "node:test";
import { daemon } from "../src/daemon.ts";
import { pair } from "./pair.ts";

test("one foreground scheduler; stopped and restarted daemons leave delivery to the extension", async (t) => {
	const { store, backend, start, child, inbox, receive, state, parent } = await pair(t);
	const task = await start("mail", { wakeParent: true, ack: "manual" });
	const { messageId } = await child.report(task, "1", "completed", "done");
	const stop = new AbortController();
	const active = daemon(store, backend, false, stop.signal);
	await assert.rejects(daemon(store, backend, true, AbortSignal.timeout(100)), { code: "BUSY" });
	stop.abort();
	await active;
	assert.equal(inbox.read(messageId).state, "pending");
	state.flush = false;
	receive().scan();
	store.write((db) => db.exec("UPDATE deliveries SET expires=0"));
	await daemon(store, backend, true, AbortSignal.timeout(20));
	receive().scan();
	assert.equal(inbox.read(messageId).state, "in_flight");
	assert.equal(parent.list()[0].wakeParent, 1);
	assert.deepEqual(state.requests, [messageId]);
});

test("a reused PID cannot strand the scheduler or an unflushed delivery", async (t) => {
	const { store, backend, start, child, inbox, receive, state } = await pair(t);
	const { messageId } = await child.report(await start("reuse", { wakeParent: true }), "1", "completed", "done");
	state.flush = false;
	receive().scan();
	store.write((db) => {
		db.prepare("INSERT INTO scheduler VALUES(1,?)").run(process.pid);
		db.exec("INSERT INTO claim_starts(scheduler,started) VALUES(1,'previous process')");
		assert.equal(
			db.prepare("UPDATE claim_starts SET started='previous process' WHERE message_id=?").run(messageId).changes,
			1,
		);
	});
	await daemon(store, backend, false, AbortSignal.abort());
	state.flush = true;
	receive().scan();
	assert.equal(inbox.ack(messageId).state, "acknowledged");
	assert.deepEqual(state.requests, [messageId]);
});

test("expired dead receiver claims are recoverable, delivered manual mail never wakes again", async (t) => {
	const { store, backend, start, child, inbox, receive, state } = await pair(t);
	const task = await start("mail", { wakeParent: true, ack: "manual" });
	const { messageId } = await child.report(task, "1", "completed", "done");
	store.write((db) => {
		db.prepare("INSERT INTO deliveries VALUES(?,2147483647,1,0,0,0)").run(messageId);
		db.exec("UPDATE messages SET state='in_flight'");
	});
	for (let i = 0; i < 2; i++) {
		await daemon(store, backend, true, AbortSignal.timeout(20));
		receive().scan();
		assert.equal(inbox.read(messageId).state, "delivered");
	}
	assert.deepEqual(state.requests, [messageId]);
});
