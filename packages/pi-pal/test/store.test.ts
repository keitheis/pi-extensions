import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";
import { openPal } from "../src/api.ts";
import { openStore } from "../src/store.ts";

function profile(t: TestContext) {
	const profileDir = mkdtempSync(join(tmpdir(), "pal store "));
	t.after(() => rmSync(profileDir, { recursive: true, force: true }));
	const dir = join(profileDir, "pi-pal");
	return { profileDir, dir, path: join(dir, "state.sqlite") };
}

test("concurrent first opens create a private, persistent WAL isolated by profile", async (t) => {
	const a = profile(t),
		b = profile(t);
	await Promise.all(
		Array.from({ length: 4 }, () =>
			promisify(execFile)(process.execPath, [
				"--eval",
				`import {openPal} from './src/api.ts'; (await openPal({profileDir:process.argv[1]})).close()`,
				a.profileDir,
			]),
		),
	);
	const store = await openStore(a.profileDir);
	store.write((db) => {
		assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
		assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode, "wal");
		db.exec("INSERT INTO agents (id,session_id,session_file) VALUES ('a','s','/a')");
	});
	assert.equal(statSync(a.dir).mode & 0o777, 0o700);
	for (const suffix of ["", "-wal", "-shm"]) assert.equal(statSync(a.path + suffix).mode & 0o777, 0o600);
	store.close();
	for (const [p, count] of [
		[a, 1],
		[b, 0],
	] as const) {
		const reopened = await openStore(p.profileDir);
		assert.equal(
			reopened.write((db) => db.prepare("SELECT count(*) AS n FROM agents").get()?.n),
			count,
		);
		reopened.close();
	}
});

test("lock contention fails explicitly and a failed transaction leaves no partial data", async (t) => {
	const a = profile(t);
	const store = await openStore(a.profileDir);
	const lock = new DatabaseSync(a.path);
	lock.exec("BEGIN IMMEDIATE");
	assert.throws(() => store.write(() => {}), { code: "BUSY" });
	lock.close();
	assert.throws(
		() =>
			store.write((db) => {
				db.exec("INSERT INTO agents (id,session_id,session_file) VALUES ('a','s','/a')");
				throw Error("abort");
			}),
		/abort/,
	);
	assert.equal(
		store.write((db) => db.prepare("SELECT count(*) AS n FROM agents").get()?.n),
		0,
	);
	store.close();
});

test("SQLITE_FULL rolls back only the failed write and preserves committed data", async (t) => {
	const a = profile(t);
	const store = await openStore(a.profileDir);
	store.write((db) => db.exec("INSERT INTO agents (id,session_id,session_file) VALUES ('a','s','/original')"));
	assert.throws(
		() =>
			store.write((db) =>
				db.exec(`
 PRAGMA max_page_count=1;
 UPDATE agents SET session_file='/partial';
 INSERT INTO agents (id,session_id,session_file) VALUES ('b','t',hex(zeroblob(65536)));
 `),
			),
		{ code: "STORAGE", message: /database or disk is full/ },
	);
	store.close();
	const reopened = await openStore(a.profileDir);
	assert.deepEqual(
		reopened.write((db) =>
			db
				.prepare("SELECT session_file FROM agents")
				.all()
				.map((row) => row.session_file),
		),
		["/original"],
	);
	reopened.close();
});

test("invalid permissions and corrupt database never reset storage", async (t) => {
	const a = profile(t);
	(await openPal(a)).close();
	const before = readFileSync(a.path);
	chmodSync(a.dir, 0o500);
	try {
		await assert.rejects(openPal(a), { code: "STORAGE" });
	} finally {
		chmodSync(a.dir, 0o700);
	}
	assert.deepEqual(readFileSync(a.path), before);
	writeFileSync(a.path, "not SQLite");
	await assert.rejects(openPal(a), { code: "STORAGE" });
	assert.equal(readFileSync(a.path, "utf8"), "not SQLite");
});

test("newer schema fences existing writers as well as new opens", async (t) => {
	const a = profile(t);
	const store = await openStore(a.profileDir);
	const newer = new DatabaseSync(a.path);
	newer.exec("PRAGMA user_version=999");
	assert.throws(() => store.write((db) => db.exec("DROP TABLE agents")), { code: "SCHEMA" });
	await assert.rejects(openPal(a), { code: "SCHEMA" });
	assert.equal(newer.prepare("PRAGMA user_version").get()?.user_version, 999);
	newer.prepare("SELECT id FROM agents").all();
	newer.close();
	store.close();
});
