import assert from "node:assert/strict";
import { mkdtempSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { context, recall } from "../src/recall.ts";
import { Store } from "../src/store.ts";

test("explicit phase wins; relayed decisions stay unconfirmed and cannot be counted again", () => {
	const s = new Store(profile(), "worker");
	const draft = { ...branch, content: "Owner says ship", kind: "decision" };
	const event = s.save(draft, "dispatch");
	assert.throws(() => s.update(event.id, 1, { ...draft, status: "archived" }, "agent"));
	for (const ref of ["summary1", "summary2"]) assert.throws(() => s.save({ ...draft, refs: [ref] }, "reflection"));
	assert.equal(s.read(event.id)[0].verification, "unverified");
	assert.deepEqual(s.search(""), []);
	const scoped = s.save({ ...branch, scope: { phase: "review" }, refs: ["code"] }, "operator");
	assert.throws(() => s.update(scoped.id, 1, { ...branch, refs: ["override"] }, "agent"));
	const prompt = "phase=build";
	assert.deepEqual(
		recall(s, context(prompt, { phase: "review" }, "."), prompt).map((m) => m.id),
		[scoped.id],
	);
	assert.deepEqual(recall(s, context(prompt, {}, "."), prompt), []);
});

const profile = () => mkdtempSync(join(tmpdir(), "rmem-"));
const branch = { kind: "fact", content: "topic 派工後驗收", scope: {}, refs: ["PR-42@abc"], reason: "switch" } as const;

test("role/profile isolation, private files and path rejection", () => {
	const root = profile();
	for (const bad of ["..", "a/b", "Lead", ""]) assert.throws(() => new Store(root, bad));
	const stores = ["lead", "dev", "reviewer", "helper"].map((role) => new Store(root, role));
	const ids = stores.map((s) => s.save({ ...branch, content: s.role }, "operator"));
	for (const s of [...stores, new Store(profile(), "lead")]) {
		for (const [i, other] of stores.entries()) {
			if (s === other) continue;
			assert.deepEqual(s.search(other.role), []);
			assert.throws(() => s.read(ids[i].id, { history: true }));
			assert.throws(() => s.update(ids[i].id, 1, branch, "operator"));
			assert.ok(!JSON.stringify(s.search("")).includes(ids[i].id));
		}
	}
	const dir = join(root, "pi-role-memory/roles/lead");
	for (const suffix of ["", "-wal", "-shm"])
		assert.equal(statSync(join(dir, `memory.sqlite${suffix}`)).mode & 0o777, 0o600);
	symlinkSync(dir, join(dir, "../linked"));
	assert.throws(() => new Store(root, "linked"));
});

test("a bounded correction leaves an editable remainder and a shared citation supports separate claims", () => {
	const s = new Store(profile(), "lead", () => 20);
	const { id } = s.save({ ...branch, validFrom: 10 }, "agent");
	s.update(id, 1, { ...branch, content: "temporary", validFrom: 15, validUntil: 17 }, "agent");
	assert.equal(s.read(id, { validAt: 16 })[0].content, "temporary");
	const [after] = s.search("topic");
	assert.equal(after.validFrom, 17);
	s.update(id, after.version, { ...branch, content: "updated" }, "agent");
	s.save({ ...branch, content: "other" }, "agent");
	assert.equal(s.search("PR-42").length, 2);
});

test("withdrawal outlasts a temporary override without blocking edits to sibling claims", () => {
	let day = 10;
	const db = new Store(profile(), "lead", () => day);
	const { id } = db.save(branch, "agent");
	const other = db.save({ ...branch, content: "sibling" }, "agent");
	day++;
	db.update(id, 1, { ...branch, content: "temporary", refs: ["correction"], validUntil: 15 }, "agent");
	day++;
	db.update(id, 2, { ...db.read(id)[0], status: "withdrawn" }, "operator");
	day = 16;
	assert.deepEqual(db.search("topic"), []);
	assert.throws(() => db.save(branch, "reflection"), /Withdrawn evidence/);
	db.update(other.id, 1, { ...branch, content: "edited sibling" }, "operator");
	assert.equal(db.search("edited")[0].id, other.id);
});

test("supersession has one knowledge boundary and never leaks its target into the past", () => {
	let now = 10;
	const db = new Store(profile(), "lead", () => now++);
	const { id } = db.save(branch, "agent");
	const target = db.save({ ...branch, content: "replacement" }, "agent");
	db.update(id, 1, { ...branch, status: "superseded", replacement: target.id }, "agent");
	const original = db.read(id, { history: true }).find((m) => m.version === 1);
	assert.ok(original?.replacedAt);
	const boundary = original.replacedAt;
	assert.equal(db.read(id, { validAt: boundary, knownAt: boundary })[0].replacement, target.id);
	assert.equal(db.read(id, { validAt: boundary, knownAt: boundary - 1 })[0].replacement, null);
	assert.equal(original.replacement, null);
});

test("a later replacement is not attributed to an earlier bounded supersession", () => {
	let now = 5;
	const db = new Store(profile(), "lead", () => now);
	const { id } = db.save(branch, "agent");
	const replace = (content: string) => db.save({ ...branch, content }, "agent").id;
	now = 10;
	db.update(id, 1, { ...branch, status: "superseded", replacement: replace("temporary"), validUntil: 20 }, "agent");
	now = 25;
	const final = replace("permanent");
	db.update(id, 2, { ...branch, status: "superseded", replacement: final }, "agent");
	assert.equal(db.read(id, { validAt: 15 })[0].replacement, null);
	assert.equal(db.read(id)[0].replacement, final);
});

test("retroactive correction preserves earlier facts, prior knowledge and withdrawal", () => {
	let day = 10;
	const at = (d: number) => Date.UTC(2026, 11, d);
	const s = new Store(profile(), "lead", () => at(day));
	const { id } = s.save(branch, "operator");
	day = 18;
	const fix = { ...branch, content: "改用main分支派工後驗收", validFrom: at(15) };
	s.update(id, 1, fix, "operator");
	assert.throws(() => s.update(id, 1, branch, "operator"));
	for (const [valid, known, word] of [
		[16, 16, "topic"],
		[16, 18, "main"],
		[14, 18, "topic"],
	] as const)
		assert.match(s.read(id, { validAt: at(valid), knownAt: at(known) })[0].content, new RegExp(word));
	for (const q of ["派工", "驗收", "main", "PR-42"]) assert.equal(s.search(q)[0].id, id);
	assert.deepEqual(s.search("topic"), []);
	day++;
	s.update(id, 2, { ...fix, status: "withdrawn" }, "operator");
	assert.deepEqual(s.search(""), []);
	assert.throws(() => s.save(fix, "operator"));
	assert.ok(s.read(id, { history: true }).length >= 3);
	const b = s.save({ ...branch, content: "other", refs: ["fresh"] }, "agent");
	assert.equal(s.update(b.id, 1, { ...fix, refs: ["new"] }, "agent").status, "candidate");
});
