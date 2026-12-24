import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openPal } from "../src/api.ts";
import type { Terminal } from "../src/backend.ts";

async function fixture(t: TestContext) {
	const profileDir = mkdtempSync(join(tmpdir(), "pal-"));
	const dir = join(profileDir, "sessions");
	mkdirSync(dir);
	const terminals = new Map<string, Terminal>();
	function terminal(address: string, parent?: string, created = 1) {
		terminals.set(address, { address, parent, created, pid: 5, state: "live" });
		return address;
	}
	function session(sessionId: string) {
		const sessionFile = join(dir, `${sessionId}.jsonl`);
		writeFileSync(sessionFile, `${JSON.stringify({ type: "session", id: sessionId })}\n`);
		return { sessionId, sessionFile, startedAt: 1 };
	}
	const options = {
		profileDir,
		backend: { inspect: async (address: string) => terminals.get(address), list: async () => [...terminals.values()] },
	};
	const pal = await openPal(options);
	t.after(() => {
		pal.close();
		rmSync(profileDir, { recursive: true, force: true });
	});
	return { pal, terminals, session, terminal, options };
}

test("out-of-order three-level registration resolves verified parents only, without cycles", async (t) => {
	const { pal, terminal, session, terminals } = await fixture(t);
	terminal("t2", "t1");
	const leaf = await pal.bind(session("leaf"), terminal("t3", "t2"));
	assert.equal((await pal.inspectBinding(leaf.agentId)).parentId, null);
	const middle = await pal.bind(session("mid"), "t2");
	const root = await pal.bind(session("root"), terminal("t1"));
	assert.equal((await pal.inspectBinding(leaf.agentId)).parentId, middle.agentId);
	assert.equal((await pal.inspectBinding(middle.agentId)).parentId, root.agentId);
	terminals.delete("t1");
	assert.equal((await pal.inspectBinding(root.agentId)).state, "unknown");
	await pal.unbind(root);
	await assert.rejects(pal.bind(session("root"), terminal("t4", "t3")), /cycle/);
});

test("reload, fork, address recycling, restart and stale event fencing", async (t) => {
	const { pal, terminal, session, terminals } = await fixture(t);
	const first = session("first");
	const old = await pal.bind(first, terminal("t1"));
	assert.deepEqual(await pal.bind(first, "t1"), old);
	const leaf = await pal.bind(session("leaf"), terminal("t2", "t1"));
	const fork = await pal.bind(session("fork"), terminal("t1", undefined, 2));
	assert.notEqual(fork.agentId, old.agentId);
	assert.equal((await pal.inspectBinding(old.agentId)).state, "unknown");
	assert.equal((await pal.inspectBinding(leaf.agentId)).parentId, old.agentId);
	const next = await pal.bind(first, terminal("t4"));
	assert.deepEqual(next, { agentId: old.agentId, generation: old.generation + 1 });
	await assert.rejects(pal.recordTurn(old, { entryId: "late", timestamp: 1, outcome: "completed" }), { code: "STALE" });
	terminals.delete("t4");
	await assert.rejects(pal.bind(first, "t4"), { code: "IDENTITY" });
});

test("a fork in the parent terminal cannot adopt earlier children in either registration order", async (t) => {
	const { pal, terminal, session } = await fixture(t);
	const first = await pal.bind(session("first"), terminal("t1"));
	terminal("t2", "t1", 2);
	terminal("t3", "t1", 3);
	await pal.unbind(first);
	const before = await pal.bind(session("before"), "t2");
	const fork = await pal.bind({ ...session("fork"), startedAt: 4 }, "t1");
	const after = await pal.bind(session("after"), "t3");
	for (const child of [before, after])
		assert.notEqual((await pal.inspectBinding(child.agentId)).parentId, fork.agentId);
	const own = await pal.bind(session("own"), terminal("t4", "t1", 5));
	assert.equal((await pal.inspectBinding(own.agentId)).parentId, fork.agentId);
});

test("two writers racing to bind one session cannot both win", async (t) => {
	const { pal, terminal, session, options } = await fixture(t);
	const other = await openPal(options);
	t.after(() => other.close());
	const shared = session("shared");
	const results = await Promise.allSettled([pal.bind(shared, terminal("t1")), other.bind(shared, terminal("t2"))]);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
	assert.equal(results.find((r) => r.status === "rejected")?.reason.code, "CONFLICT");
});

test("header, profile and original path must match", async (t) => {
	const { pal, terminal, session } = await fixture(t);
	const other = await fixture(t);
	const a = session("a");
	terminal("t1");
	await assert.rejects(pal.bind(other.session("other"), "t1"), { code: "IDENTITY" });
	await assert.rejects(pal.bind({ ...a, sessionId: "wrong" }, "t1"), { code: "IDENTITY" });
	await pal.bind(a, "t1");
	const copy = session("copy");
	writeFileSync(copy.sessionFile, `${JSON.stringify({ type: "session", id: "a" })}\n`);
	await assert.rejects(pal.bind({ ...copy, sessionId: "a" }, "t1"), { code: "IDENTITY" });
});
