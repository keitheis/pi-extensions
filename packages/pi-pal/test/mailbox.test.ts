import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, unlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { mailbox } from "../src/mailbox.ts";
import { pair } from "./pair.ts";

test("offline reports survive lost hints and file removal; only original session can read or ack", async (t) => {
	const { start, child, owner, bind, reg, store, receive, file, state } = await pair(t);
	const task = await start("offline");
	await reg.unbind(owner);
	const fork = await bind("fork", "t3");
	const path = file("report");
	writeFileSync(path, "snapshot");
	const { messageId } = await child.reportFile(task, "one", "completed", path);
	unlinkSync(path);
	const other = mailbox(store, fork);
	assert.deepEqual(other.list(), []);
	assert.deepEqual(other.pendingCounts(), [{ sessionId: "owner", count: 1 }]);
	assert.throws(() => other.read(messageId), { code: "IDENTITY" });
	assert.throws(() => other.ack(messageId), { code: "IDENTITY" });
	appendFileSync(file("owner"), '{"type":"custom","customType":"pi-pal:report","id":\n');
	const rebound = await bind("owner", "t4");
	const box = mailbox(store, rebound);
	assert.throws(() => box.ack(messageId), { code: "CONFLICT" });
	receive("manual", rebound).scan();
	assert.equal(box.read(messageId).body, "snapshot");
	assert.equal(box.list()[0].state, "delivered");
	assert.equal(state.notifications.length, 1);
	assert.throws(() => receive().scan(), { code: "STALE" });
});

test("unflushed entries survive lease expiry, reload and competing scans without reinsertion", async (t) => {
	const { start, child, parent, inbox, receive, state, branch, file } = await pair(t);
	const task = await start("two");
	await child.report(task, "1", "blocked", "first");
	state.flush = false;
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const r = receive();
	r.scan();
	for (let i = 0; i < 5; i++) {
		t.mock.timers.tick(15_000);
		r.scan();
	}
	assert.match(state.notifications.at(-1) ?? "", /unverified/);
	receive().scan();
	assert.equal(branch.length, 2);
	assert.equal(inbox.list()[0].state, "in_flight");
	appendFileSync(file("owner"), `${JSON.stringify(branch.at(-1))}\n`);
	await parent.unblock(task);
	await child.report(task, "2", "completed", "second");
	state.flush = true;
	receive().scan();
	receive().scan();
	assert.deepEqual(
		inbox.list().map((m) => m.state),
		["delivered", "delivered"],
	);
	assert.equal(branch.length, 3);
});

for (const flush of [false, true])
	test(`process exits after wake claim, disk evidence: ${flush}`, async (t) => {
		const { start, child, inbox, owner, store, file, receive, state } = await pair(t);
		const { messageId } = await child.report(await start("wake", { wakeParent: true }), "1", "completed", "done");
		const script = `import {appendFileSync} from 'node:fs';import {openStore} from './src/store.ts';import {receiver} from './src/receiver.ts';
 const store=await openStore(${JSON.stringify(store.profileDir)});
 const pi={sendMessage(msg){if(${flush})appendFileSync(${JSON.stringify(file("owner"))},JSON.stringify({...msg,type:'custom_message',id:'wake',parentId:'root'})+'\\n');process.exit(42)}};
 receiver(store,${JSON.stringify(owner)},pi,{isIdle:()=>true,sessionManager:{getSessionId:()=> 'owner',getSessionFile:()=>${JSON.stringify(file("owner"))},getLeafId:()=> 'root',getBranch:()=>[{id:'root'}]}}).scan()`;
		const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
		assert.equal(result.status, 42, result.stderr);
		receive().scan();
		receive().scan();
		assert.deepEqual(state.requests, []);
		assert.equal(state.notifications.length, flush ? 0 : 1);
		assert.equal(inbox.read(messageId).state, "delivered");
	});
