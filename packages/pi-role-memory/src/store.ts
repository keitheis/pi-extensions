import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Scope = { project?: string; repo?: string; phase?: string; taskId?: string };
export const kinds = ["preference", "fact", "decision", "event", "lesson", "strategy", "hypothesis"];
export type Source = "verified" | "operator" | "dispatch" | "agent" | "tool" | "reflection" | "unknown";
type Status = "active" | "candidate" | "disputed" | "withdrawn" | "archived" | "superseded";
export type Draft = {
	kind: string;
	content: string;
	scope: Scope;
	reason: string;
	refs: readonly string[];
	status?: Status;
	validFrom?: number;
	validUntil?: number | null;
	replacement?: string;
	counter?: boolean;
};
export type Memory = Draft & {
	id: string;
	version: number;
	status: Status;
	verification: string;
	recordedAt: number;
	replacedAt: number | null;
	source: Source;
};
export function summary(value: unknown, max = 800) {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		value.length > max ||
		/\p{Cc}|(?:password|token|api[_-]?key|secret)\s*[:=]|bearer\s|-----BEGIN |(?:sk-|gh[pousr]_)[\w-]{12}/iu.test(value)
	)
		throw Error("Expected a short non-sensitive summary or reference");
	return value.trim();
}
export function references(refs: unknown) {
	if (!Array.isArray(refs) || !refs.length || refs.length > 12) throw Error("Evidence required");
	return [...new Set(refs.map((x) => summary(x, 180)))].sort();
}
export function validateRole(role: string) {
	if (typeof role !== "string" || !/^[a-z0-9-]{1,80}$/.test(role)) throw Error("Invalid memory role");
	return role;
}
function database(profile: string, role: string) {
	validateRole(role);
	mkdirSync(profile, { recursive: true, mode: 0o700 });
	if (!lstatSync(profile).isDirectory()) throw Error("Invalid profile");
	let dir = profile;
	for (const part of ["pi-role-memory", "roles", role]) {
		dir = join(dir, part);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (!lstatSync(dir).isDirectory()) throw Error("Unsafe role directory");
		chmodSync(dir, 0o700);
	}
	const path = join(dir, "memory.sqlite");
	for (const suffix of ["", "-wal", "-shm", "-journal"]) {
		const file = path + suffix;
		const stat = lstatSync(file, { throwIfNoEntry: false });
		if (stat) {
			if (!stat.isFile() || stat.nlink !== 1) throw Error("Unsafe database file");
			chmodSync(file, 0o600);
		}
	}
	closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600));
	const db = new DatabaseSync(path);
	try {
		db.exec("PRAGMA busy_timeout=500;PRAGMA foreign_keys=ON");
		const version = db.prepare("PRAGMA user_version").get()?.user_version;
		if (version !== 0 && version !== 1) throw Error("Unsupported memory schema");
		db.exec("PRAGMA journal_mode=WAL");
		if (version === 0)
			db.exec(`BEGIN IMMEDIATE;
 CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,kind TEXT,version INTEGER,replacement TEXT REFERENCES memories(id));
 CREATE TABLE IF NOT EXISTS memory_versions(
 row INTEGER PRIMARY KEY,id TEXT REFERENCES memories(id),version INTEGER,content TEXT,scope TEXT,status TEXT,verification TEXT,reason TEXT,
 valid_from INTEGER,valid_until INTEGER,recorded_at INTEGER,replaced_at INTEGER);
 CREATE INDEX IF NOT EXISTS by_id ON memory_versions(id,replaced_at);
 CREATE TABLE IF NOT EXISTS memory_sources(row INTEGER REFERENCES memory_versions(row),source TEXT,ref TEXT,counter INTEGER,PRIMARY KEY(row,ref));
 CREATE INDEX IF NOT EXISTS evidence ON memory_sources(ref);
 CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(content);
 CREATE TABLE IF NOT EXISTS memory_events(
 id TEXT PRIMARY KEY,event_key TEXT UNIQUE,task TEXT,trigger TEXT,input TEXT,state TEXT DEFAULT 'pending',
 attempt INTEGER DEFAULT 0,lease INTEGER,retry INTEGER DEFAULT 0,revision INTEGER,model TEXT,
 created INTEGER,finished INTEGER,result TEXT,error TEXT,usage TEXT);
 CREATE TABLE IF NOT EXISTS observations(at INTEGER,kind TEXT,detail TEXT);
 PRAGMA user_version=1;COMMIT;`);
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
const select = `SELECT v.id,m.kind,
 CASE WHEN v.status='superseded' AND v.row=(SELECT max(h.row) FROM memory_versions h WHERE h.id=v.id AND h.replaced_at IS NULL)
 THEN m.replacement END AS replacement,v.version,v.content,v.scope,v.status,v.verification,v.reason,
 v.valid_from validFrom,v.valid_until validUntil,v.recorded_at recordedAt,v.replaced_at replacedAt,
 (SELECT source FROM memory_sources WHERE row=v.row LIMIT 1) source,
 (SELECT json_group_array(ref) FROM memory_sources WHERE row=v.row) refs,
 (SELECT max(counter) FROM memory_sources WHERE row=v.row) counter
 FROM memory_versions v JOIN memories m ON m.id=v.id`;
function decode(row: Record<string, unknown>): Memory {
	return {
		...row,
		scope: JSON.parse(String(row.scope)),
		refs: JSON.parse(String(row.refs)),
		counter: Boolean(row.counter),
	} as Memory;
}
export class Store {
	readonly db: DatabaseSync;
	readonly role: string;
	readonly clock: () => number;
	private transactionTime?: number;
	constructor(profile: string, role: string, clock = Date.now) {
		this.role = role;
		this.clock = () => this.transactionTime ?? clock();
		this.db = database(profile, role);
	}
	atomic<T>(fn: () => T): T {
		if (this.db.isTransaction) return fn();
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.transactionTime = this.clock();
			const result = fn();
			this.db.exec("COMMIT");
			return result;
		} catch (e) {
			this.db.exec("ROLLBACK");
			throw e;
		} finally {
			this.transactionTime = undefined;
		}
	}
	read(id: string, options: { history?: boolean; validAt?: number; knownAt?: number } = {}) {
		const now = this.clock();
		const rows = options.history
			? this.db.prepare(`${select} WHERE v.id=? ORDER BY v.row DESC`).all(id)
			: this.db
					.prepare(
						select +
							` WHERE v.id=?1 AND valid_from<=?2 AND (valid_until IS NULL OR ?2<valid_until)
 AND recorded_at<=?3 AND (replaced_at IS NULL OR ?3<replaced_at)`,
					)
					.all({ "1": id, "2": options.validAt ?? now, "3": options.knownAt ?? now });
		if (!rows.length) throw Error("Memory not found");
		return rows.map(decode);
	}
	search(query: string, includeInactive = false) {
		const now = this.clock(),
			q = query.trim();
		const fts = /^[a-zA-Z0-9 ]+$/.test(q);
		const match = fts ? "v.row IN (SELECT rowid FROM memory_fts WHERE memory_fts MATCH ?) OR " : "";
		return this.db
			.prepare(
				select +
					` WHERE replaced_at IS NULL AND valid_from<=? AND (valid_until IS NULL OR ?<valid_until)
 ${includeInactive ? "" : "AND status='active'"} AND (${match}instr(v.content,?) OR EXISTS(SELECT 1 FROM memory_sources WHERE row=v.row AND instr(ref,?)))
 ORDER BY recorded_at DESC,v.row DESC`,
			)
			.all(now, now, ...(fts ? [`"${q}"`] : []), q, q)
			.map(decode);
	}
	save(d: Draft, source: Source) {
		return this.atomic(() => {
			const id = randomUUID();
			this.db.prepare("INSERT INTO memories VALUES(?,?,0,NULL)").run(id, d.kind);
			return this.write(id, 1, d, source);
		});
	}
	update(id: string, expected: number, d: Draft, source: Source) {
		return this.atomic(() => {
			const old = this.read(id)[0];
			if (
				source === "dispatch" ||
				source === "unknown" ||
				old.version !== expected ||
				old.kind !== d.kind ||
				old.status === "withdrawn" ||
				old.status === "superseded" ||
				(old.verification === "owner" && source !== "operator") ||
				(old.status !== "active" && source !== "operator")
			)
				throw Error("Version or authority conflict");
			const now = this.clock();
			if (d.status === "withdrawn")
				d = { ...old, status: "withdrawn", counter: false, validFrom: now, validUntil: null, reason: d.reason };
			const start = d.validFrom ?? now;
			if (
				source !== "operator" &&
				this.db
					.prepare(
						"SELECT 1 FROM memory_versions WHERE id=? AND replaced_at IS NULL AND (verification='owner' OR status<>'active') AND (valid_until IS NULL OR valid_until>?) AND (? IS NULL OR valid_from<?)",
					)
					.get(id, start, d.validUntil ?? null, d.validUntil ?? null)
			)
				throw Error("Protected validity interval");
			if (start > now) throw Error("Future changes require a new memory");
			const end = d.validUntil ?? null;
			const closed = this.db
				.prepare(
					"UPDATE memory_versions SET replaced_at=? WHERE id=? AND replaced_at IS NULL RETURNING row,valid_from,valid_until",
				)
				.all(now, id);
			const preserve = (row: number, from: number, until: number | null) => {
				const copy = this.db
					.prepare(
						`INSERT INTO memory_versions SELECT NULL,id,?,content,scope,status,verification,reason,?,?,?,NULL FROM memory_versions WHERE row=?`,
					)
					.run(expected + 1, from, until, now, row);
				this.db
					.prepare("INSERT INTO memory_sources SELECT ?,source,ref,counter FROM memory_sources WHERE row=?")
					.run(copy.lastInsertRowid, row);
				this.db
					.prepare("INSERT INTO memory_fts(rowid,content) SELECT row,content FROM memory_versions WHERE row=?")
					.run(copy.lastInsertRowid);
			};
			for (const segment of closed) {
				const row = Number(segment.row),
					from = Number(segment.valid_from),
					until = segment.valid_until as number | null;
				this.db.prepare("DELETE FROM memory_fts WHERE rowid=?").run(row);
				if (from < start) preserve(row, from, Math.min(start, until ?? Infinity));
				if (end !== null && (until === null || until > end)) preserve(row, Math.max(end, from), until);
			}
			return this.write(id, expected + 1, { ...d, validFrom: start }, source, old.refs);
		});
	}
	private write(id: string, version: number, d: Draft, source: Source, priorRefs: readonly string[] = []) {
		const now = this.clock(),
			start = d.validFrom ?? now,
			end = d.validUntil ?? null;
		if (
			!kinds.includes(d.kind) ||
			!Number.isSafeInteger(start) ||
			start > now ||
			(end !== null && (!Number.isSafeInteger(end) || end <= start))
		)
			throw Error("Invalid type or validity");
		for (const [k, v] of Object.entries(d.scope)) {
			if (!["project", "repo", "phase", "taskId"].includes(k)) throw Error("Invalid scope");
			summary(v, 180);
		}
		const refs = references(d.refs),
			content = summary(d.content);
		const other = this.db
			.prepare(
				"SELECT status FROM memory_versions WHERE id<>? AND content=? COLLATE NOCASE AND replaced_at IS NULL AND valid_from<=? AND (valid_until IS NULL OR valid_until>?) ORDER BY row DESC LIMIT 1",
			)
			.get(id, content, now, now);
		if (other && other.status !== "withdrawn" && d.status !== "withdrawn") throw Error("Duplicate memory");
		if (
			d.status !== "withdrawn" &&
			refs.some(
				(ref) =>
					!priorRefs.includes(ref) &&
					this.db
						.prepare(`SELECT 1 FROM memory_sources s JOIN memory_versions v USING(row)
 WHERE s.ref=? AND v.id<>? AND EXISTS(SELECT 1 FROM memory_versions w WHERE w.id=v.id AND w.status='withdrawn')`)
						.get(ref, id),
			)
		)
			throw Error("Withdrawn evidence");
		const confirmed = source === "operator";
		const status =
			other && d.status !== "withdrawn" && (version === 1 || !confirmed)
				? "candidate"
				: d.counter
					? "disputed"
					: !confirmed &&
							(source === "unknown" || source === "dispatch" || d.kind === "decision" || d.kind === "hypothesis") &&
							(!d.status || d.status === "active")
						? "candidate"
						: (d.status ?? "active");
		if (d.replacement === id || (status === "superseded" && !d.replacement)) throw Error("Invalid replacement");
		if (
			!this.db
				.prepare("UPDATE memories SET version=?,replacement=? WHERE id=? AND version=?")
				.run(version, d.replacement ?? null, id, version - 1).changes
		)
			throw Error("Stale version");
		const row = this.db
			.prepare("INSERT INTO memory_versions VALUES(NULL,?,?,?,?,?,?,?,?,?,?,NULL)")
			.run(
				id,
				version,
				content,
				JSON.stringify(d.scope),
				status,
				confirmed ? "owner" : status === "candidate" ? "unverified" : source === "verified" ? "verified" : "observed",
				summary(d.reason),
				start,
				end,
				now,
			).lastInsertRowid;
		for (const ref of refs)
			this.db.prepare("INSERT INTO memory_sources VALUES(?,?,?,?)").run(row, source, ref, Number(!!d.counter));
		this.db.prepare("INSERT INTO memory_fts(rowid,content) VALUES(?,?)").run(row, content);
		return { id, version, status };
	}
}
