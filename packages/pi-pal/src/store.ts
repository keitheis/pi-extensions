import { closeSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { PalError } from "./error.ts";

const version = 1;
const applicationId = 0x50414c;
const schema = `
CREATE TABLE agents (
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, session_file TEXT NOT NULL,
 parent_id TEXT REFERENCES agents(id), generation INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE bindings (
 agent_id TEXT NOT NULL REFERENCES agents(id), generation INTEGER NOT NULL,
 address TEXT NOT NULL, parent_id TEXT REFERENCES agents(id), identity TEXT NOT NULL,
 PRIMARY KEY(agent_id,generation)
) STRICT;
CREATE TABLE turns (
 session_id TEXT NOT NULL REFERENCES agents(session_id), entry_id TEXT NOT NULL,
 timestamp INTEGER NOT NULL, outcome TEXT NOT NULL, PRIMARY KEY(session_id,entry_id)
) STRICT;
CREATE TABLE tasks (
 id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES agents(id),
 worker_id TEXT NOT NULL, generation INTEGER NOT NULL, key TEXT NOT NULL,
 start_entry TEXT, state TEXT NOT NULL, ack TEXT NOT NULL DEFAULT 'auto',
 recovery TEXT NOT NULL DEFAULT 'detect', wake_parent INTEGER NOT NULL DEFAULT 0,
 UNIQUE(owner_id,key), FOREIGN KEY(worker_id,generation) REFERENCES bindings(agent_id,generation)
) STRICT;
CREATE UNIQUE INDEX active_task ON tasks(worker_id) WHERE state IN ('running','blocked','interrupted');
CREATE TABLE reports (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
 worker_id TEXT NOT NULL REFERENCES agents(id), key TEXT NOT NULL, status TEXT NOT NULL,
 body TEXT NOT NULL, late INTEGER NOT NULL DEFAULT 0, UNIQUE(worker_id,task_id,key)
) STRICT;
CREATE TABLE messages (
 id TEXT PRIMARY KEY, report_id TEXT NOT NULL UNIQUE REFERENCES reports(id),
 recipient_id TEXT NOT NULL REFERENCES agents(id), state TEXT NOT NULL DEFAULT 'pending',
 wake_attempted INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE receipts (
 message_id TEXT PRIMARY KEY REFERENCES messages(id), entry_id TEXT NOT NULL,
 delivered_at INTEGER NOT NULL, acknowledged_at INTEGER
) STRICT;
PRAGMA application_id=${applicationId};
PRAGMA user_version=${version};`;

const deliverySchema = `
CREATE TABLE IF NOT EXISTS managed (
 session_id TEXT PRIMARY KEY, lock TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS scheduler (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), pid INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS assignments (
 task_id TEXT PRIMARY KEY REFERENCES tasks(id), owner_leaf TEXT, generation INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS deliveries (
 message_id TEXT PRIMARY KEY REFERENCES messages(id), pid INTEGER NOT NULL,
 generation INTEGER NOT NULL, claimed INTEGER NOT NULL, expires INTEGER NOT NULL, wake INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS claim_starts (
 message_id TEXT UNIQUE REFERENCES deliveries(message_id) ON DELETE CASCADE,
 scheduler INTEGER UNIQUE REFERENCES scheduler(singleton) ON DELETE CASCADE,
 started TEXT NOT NULL, CHECK ((message_id IS NULL) != (scheduler IS NULL))
) STRICT;
CREATE TABLE IF NOT EXISTS opened (
 message_id TEXT PRIMARY KEY REFERENCES receipts(message_id), leaf TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS heartbeats (
 agent_id TEXT PRIMARY KEY REFERENCES agents(id), beat INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS alerts (
 id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), text TEXT NOT NULL,
 delivered INTEGER NOT NULL DEFAULT 0
) STRICT;`;

export type Store = Awaited<ReturnType<typeof openStore>>;

export async function loadSqlite() {
	try {
		return await import("node:sqlite");
	} catch (error) {
		throw new PalError(
			"SQLITE_UNAVAILABLE",
			"Node SQLite is unavailable. Use Node >=26.13.1 with node:sqlite enabled.",
			error,
		);
	}
}

function storageError(error: unknown) {
	if (error instanceof PalError) return error;
	if (
		error instanceof Error &&
		"errcode" in error &&
		typeof error.errcode === "number" &&
		[5, 6].includes(error.errcode & 255)
	)
		return new PalError("BUSY", "Pi Agent Link database is busy", error);
	return new PalError("STORAGE", `Pi Agent Link storage failure: ${error}`, error);
}

function checkPrivate(path: string, directory = false) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat && !directory) return;
	if (
		!stat ||
		(directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
		(stat.mode & 0o777) !== (directory ? 0o700 : 0o600) ||
		stat.uid !== process.getuid?.()
	) {
		throw new PalError("STORAGE", `Expected private ${directory ? "directory" : "file"}: ${path}`);
	}
}

function prepareFile(profileDir: string) {
	const dir = join(profileDir, "pi-pal");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	checkPrivate(dir, true);
	const path = join(dir, "state.sqlite");
	for (const suffix of ["-wal", "-shm", "-journal"]) checkPrivate(path + suffix);
	try {
		closeSync(openSync(path, "wx", 0o600));
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
		checkPrivate(path);
	}
	return path;
}

function transaction<T>(db: DatabaseSync, operation: (db: DatabaseSync) => T, initialize = false): T {
	try {
		db.exec("BEGIN IMMEDIATE");
		const current = db.prepare("PRAGMA user_version").get()?.user_version;
		const app = db.prepare("PRAGMA application_id").get()?.application_id;
		if (initialize && current === 0 && app === 0 && !db.prepare("SELECT 1 FROM sqlite_schema").get()) db.exec(schema);
		else if (current !== version || app !== applicationId)
			throw new PalError("SCHEMA", `Incompatible Pi Agent Link database (version ${current})`);
		const result = operation(db);
		if (result instanceof Promise) throw new PalError("STORAGE", "Transaction callbacks must be synchronous");
		db.exec("COMMIT");
		return result;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw storageError(error);
	}
}

async function enableWal(db: DatabaseSync) {
	for (let attempt = 0; ; attempt++) {
		try {
			if (db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal")
				throw new PalError("STORAGE", "Cannot enable WAL");
			return;
		} catch (error) {
			if (attempt >= 4 || storageError(error).code !== "BUSY") throw error;
			await delay(20);
		}
	}
}

export async function openStore(profile: string) {
	const { DatabaseSync } = await loadSqlite();
	try {
		const profileDir = realpathSync(profile);
		const db = new DatabaseSync(prepareFile(profileDir), { timeout: 500, enableForeignKeyConstraints: true });
		try {
			transaction(db, (db) => db.exec(deliverySchema), true);
			await enableWal(db);
			return {
				profileDir,
				write: <T>(operation: (db: DatabaseSync) => T extends PromiseLike<unknown> ? never : T) =>
					transaction(db, operation),
				close: () => db.close(),
			};
		} catch (error) {
			db.close();
			throw error;
		}
	} catch (error) {
		throw storageError(error);
	}
}
