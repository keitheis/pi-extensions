import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Backend, Binding, Registry, Session, Terminal } from "./backend.ts";
import { PalError } from "./error.ts";
import { bindManaged, detectBypass, type Runtime } from "./recovery.ts";
import type { openStore } from "./store.ts";

export function verifyFile(profile: string, { sessionId, sessionFile }: Session) {
	try {
		const file = realpathSync(sessionFile);
		if (sessionId && file.startsWith(join(profile, "sessions") + sep)) {
			const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
			try {
				if (fstatSync(fd).isFile()) {
					const bytes = Buffer.alloc(65536);
					const length = readSync(fd, bytes);
					const end = bytes.subarray(0, length).indexOf(10);
					if (end > 0) {
						const header = JSON.parse(bytes.toString("utf8", 0, end));
						if (header.type === "session" && header.id === sessionId) return file;
					}
				}
			} finally {
				closeSync(fd);
			}
		}
	} catch (error) {
		throw new PalError("IDENTITY", "Cannot verify Pi session file", error);
	}
	throw new PalError("IDENTITY", "Session header or profile does not match");
}

export const token = ({ address, created, pid }: Terminal) => JSON.stringify([address, created, pid]);
const current = `SELECT a.id AS agentId,a.session_file AS file,a.session_id AS sessionId,a.generation,a.parent_id AS parentId,b.address,b.identity,
 json_extract(b.identity,'$.startedAt') AS startedAt,json_extract(b.identity,'$.terminal') AS terminal,json_extract(b.identity,'$.active') AS active
 FROM agents a JOIN bindings b ON a.id=b.agent_id AND a.generation=b.generation`;
interface Row extends Binding {
	file: string;
	sessionId: string;
	parentId: string | null;
	address: string;
	identity: string;
	terminal: string;
	active: number;
	startedAt: number;
}
function lookup(db: DatabaseSync, by: "id" | "session_id" | "address", value: string) {
	const condition = by === "address" ? `b.address=? AND json_extract(b.identity,'$.active')=1` : `a.${by}=?`;
	return db.prepare(`${current} WHERE ${condition}`).get(value) as Row | undefined;
}
export function requireCurrent(db: DatabaseSync, binding: Binding) {
	const row = lookup(db, "id", binding.agentId);
	if (!row?.active || row.generation !== binding.generation)
		throw new PalError("STALE", "Binding is no longer current");
	return row;
}
function release(db: DatabaseSync, { agentId, generation }: Binding) {
	db.prepare(`UPDATE bindings SET identity=json_set(identity,'$.active',0) WHERE agent_id=? AND generation=?`).run(
		agentId,
		generation,
	);
}
function link(db: DatabaseSync, child: string, parent: string) {
	const cycle = db
		.prepare(
			`WITH RECURSIVE ancestors(id) AS (SELECT ? UNION SELECT parent_id FROM agents JOIN ancestors ON agents.id=ancestors.id WHERE parent_id IS NOT NULL) SELECT 1 FROM ancestors WHERE id=?`,
		)
		.get(parent, child);
	if (cycle) throw new PalError("CONFLICT", "Parent relationship would create a cycle");
	db.prepare("UPDATE agents SET parent_id=? WHERE id=?").run(parent, child);
	db.prepare(
		"UPDATE bindings SET parent_id=? WHERE agent_id=? AND generation=(SELECT generation FROM agents WHERE id=?)",
	).run(parent, child, child);
	db.prepare(
		`UPDATE tasks SET generation=(SELECT generation FROM agents WHERE id=worker_id)
 WHERE worker_id=? AND owner_id=? AND state IN ('running','blocked')
 AND NOT EXISTS (SELECT 1 FROM managed m JOIN agents a ON a.session_id=m.session_id WHERE a.id=worker_id)`,
	).run(child, parent);
}

export function registry(store: Awaited<ReturnType<typeof openStore>>, backend: Backend, runtime?: Runtime): Registry {
	return {
		async bind(session, address) {
			const managed = detectBypass(store, session.sessionId);
			const startedAt = session.startedAt ?? Date.now();
			const file = verifyFile(store.profileDir, session);
			const [before, priorOccupant] = store.write((db) => [
				lookup(db, "session_id", session.sessionId),
				lookup(db, "address", address),
			]);
			if (before && before.file !== file) throw new PalError("IDENTITY", "Session file changed");
			const terminal = await backend.inspect(address);
			if (!terminal || terminal.address !== address || terminal.state !== "live")
				throw new PalError("IDENTITY", "Cannot verify live terminal");
			const key = token(terminal);
			if (before?.active && before.address !== address) {
				const old = await backend.inspect(before.address);
				if ((!old && !managed) || (old && token(old) === before.terminal && old.state === "live"))
					throw new PalError("CONFLICT", "Previous terminal may still be active");
			}
			const parent = terminal.parent ? await backend.inspect(terminal.parent) : undefined;
			const parentKey =
				parent && parent.address === terminal.parent && parent.created <= terminal.created ? token(parent) : null;
			return store.write((db) => {
				const previous = lookup(db, "session_id", session.sessionId);
				if (previous?.generation !== before?.generation || previous?.identity !== before?.identity)
					throw new PalError("CONFLICT", "Concurrent session binding");
				const occupant = lookup(db, "address", address);
				if (occupant?.agentId !== priorOccupant?.agentId || occupant?.generation !== priorOccupant?.generation)
					throw new PalError("CONFLICT", "Concurrent terminal binding");
				if (occupant?.terminal === key) {
					if (occupant.sessionId !== session.sessionId) throw new PalError("CONFLICT", "Terminal already bound");
					bindManaged(db, session.sessionId, occupant, terminal, parent, runtime, store.profileDir);
					return { agentId: occupant.agentId, generation: occupant.generation };
				}
				if (occupant) release(db, occupant);
				if (previous?.active) release(db, previous);
				const agentId = previous?.agentId ?? randomUUID();
				const generation = (previous?.generation ?? 0) + 1;
				if (previous) db.prepare("UPDATE agents SET generation=?,parent_id=NULL WHERE id=?").run(generation, agentId);
				else
					db.prepare("INSERT INTO agents(id,session_id,session_file,generation) VALUES(?,?,?,?)").run(
						agentId,
						session.sessionId,
						file,
						generation,
					);
				db.prepare("INSERT INTO bindings(agent_id,generation,address,identity) VALUES(?,?,?,?)").run(
					agentId,
					generation,
					address,
					JSON.stringify({
						terminal: key,
						active: 1,
						startedAt,
						created: terminal.created,
						parent: parentKey,
						parentAddress: terminal.parent,
					}),
				);
				if (parentKey && parent) {
					const owner = lookup(db, "address", parent.address);
					if (owner?.terminal === parentKey && owner.startedAt <= terminal.created) link(db, agentId, owner.agentId);
				}
				const waiting = db
					.prepare(
						`${current} WHERE a.parent_id IS NULL AND json_extract(b.identity,'$.active')=1 AND json_extract(b.identity,'$.created')>=? AND
 (json_extract(b.identity,'$.parent')=? OR (json_extract(b.identity,'$.parent') IS NULL AND json_extract(b.identity,'$.parentAddress')=? AND json_extract(b.identity,'$.created')>=?))`,
					)
					.all(startedAt, key, address, terminal.created);
				for (const child of waiting) link(db, String(child.agentId), agentId);
				bindManaged(db, session.sessionId, { agentId, generation }, terminal, parent, runtime, store.profileDir);
				return { agentId, generation };
			});
		},
		async inspectBinding(agentId) {
			const row = store.write((db) => lookup(db, "id", agentId));
			if (!row) throw new PalError("IDENTITY", "No such agent");
			const terminal = row.active ? await backend.inspect(row.address) : undefined;
			const state = terminal && token(terminal) === row.terminal ? terminal.state : "unknown";
			return { agentId, generation: row.generation, address: row.address, parentId: row.parentId, state };
		},
		async recordTurn(binding, turn) {
			store.write((db) => {
				const row = requireCurrent(db, binding);
				db.prepare(
					"INSERT INTO turns(session_id,entry_id,timestamp,outcome) VALUES(?,?,?,?) ON CONFLICT(session_id,entry_id) DO NOTHING",
				).run(row.sessionId, turn.entryId, turn.timestamp, turn.outcome);
			});
		},
		async unbind(binding) {
			store.write((db) => release(db, requireCurrent(db, binding)));
		},
	};
}
