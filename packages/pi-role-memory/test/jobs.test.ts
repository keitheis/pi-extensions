import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Jobs } from "../src/jobs.ts";
import { Store } from "../src/store.ts";

const checkpoint = { summary: "reviewed", sourceRefs: ["PR-8@aa"] };
const proposal = { content: "Check branch", kind: "lesson", reason: "review", scope: {}, refs: checkpoint.sourceRefs };
function setup() {
	const root = mkdtempSync(join(tmpdir(), "jobs-"));
	let now = Date.UTC(2026, 11, 14);
	const open = () => new Jobs(new Store(root, "reviewer", () => now));
	const a = open(),
		b = open();
	const id = a.checkpoint("task", "report", checkpoint);
	return {
		a,
		b,
		id,
		advance: () => {
			now += 300000;
		},
	};
}
test("competing claims and expired result cannot double commit", async () => {
	const { a, b, advance } = setup();
	const models = { task: "one", weekly: "two" };
	const calls: string[] = [];
	await a.run(models, async (model) => {
		calls.push(model);
		assert.equal(await b.run(models, async () => assert.fail()), false);
		advance();
		await b.run(models, async (model) => {
			calls.push(model);
			return { proposals: [proposal] };
		});
		return { proposals: [{ ...proposal, content: "stale" }] };
	});
	for (let i = 0; i < 3; i++)
		await b.run(models, async (model) => {
			calls.push(model);
			return { proposals: [] };
		});
	assert.deepEqual(calls, ["one", "one", "two"]);
	assert.equal(b.store.search("")[0].content, "Check branch");
	assert.equal(b.stats().recurrence, "unevaluated");
	assert.equal(b.stats().pending, 0);
});

test("withdrawal and cancellation fence a running proposal", async () => {
	const { a, b } = setup();
	const old = b.store.save({ ...proposal, refs: ["user"] }, "operator");
	await a.run({ task: "one" }, async () => {
		b.store.update(old.id, 1, { ...proposal, refs: ["user"], status: "withdrawn" }, "operator");
		return { proposals: [proposal] };
	});
	assert.deepEqual(b.store.search(""), []);
	await a.run({ task: "one" }, async () => {
		b.cancel("task");
		return { proposals: [proposal] };
	});
	assert.deepEqual(b.store.search(""), []);
	assert.equal(await b.run({ task: "one" }, async () => assert.fail()), false);
});

test("expired leases also count toward the retry cap", async () => {
	const { a, advance } = setup();
	let calls = 0;
	for (let i = 0; i < 4; i++)
		await a.run({ task: "slow" }, async () => {
			calls++;
			advance();
			return { proposals: [] };
		});
	assert.equal(calls, 3);
	assert.equal(a.stats().failed, 1);
});

test("no provider fallback; retries stop at three until manually reset", async () => {
	const { a, id, advance } = setup();
	let calls = 0;
	for (const model of [undefined, "bad", "bad", "bad", "bad"]) {
		await a.run({ task: model }, async () => {
			calls++;
			throw Error("offline");
		});
		advance();
	}
	assert.equal(calls, 3);
	assert.equal(a.stats().failed, 1);
	a.retry(id);
	await a.run({ task: "good" }, async () => ({ proposals: [] }));
	assert.equal(a.stats().failed, 0);
});
