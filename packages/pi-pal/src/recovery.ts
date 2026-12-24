import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Backend, Binding, Terminal } from "./backend.ts";
import { PalError } from "./error.ts";
import { gone } from "./receiver.ts";
import { requireCurrent, token, verifyFile } from "./registry.ts";
import type { Store } from "./store.ts";

interface Spec {
	launcher: string;
	fingerprint: string;
	model: string;
	thinking: string;
	cwd: string;
}
type Mode = "resume" | "continue";
interface Intent {
	id: string;
	task: string;
	owner: string;
	parent: string;
	mode: Mode;
	address?: string;
	through?: number;
}
interface Lock {
	spec: Spec;
	nonce: string;
	wrapper: number;
	child?: number;
	terminal: string;
	generation: number;
	parent?: string;
	bound?: boolean;
	failed?: boolean;
	conflict?: boolean;
	pending?: Intent;
	restart?: Intent;
	prompted?: boolean;
}
export interface Runtime {
	model: string;
	thinking: string;
	cwd: string;
}
const denied = (reason: string) => new PalError("CONFLICT", reason);
const unsupported = () =>
	new PalError(
		"UNSUPPORTED",
		"Recovery requires pi-pal run with an exclusive trusted launcher and no external restart authority",
	);
function load(db: DatabaseSync, id: string): Lock | undefined {
	const row = db.prepare("SELECT lock FROM managed WHERE session_id=?").get(id);
	if (row) return JSON.parse(String(row.lock));
}
function save(db: DatabaseSync, id: string, lock: Lock) {
	db.prepare("INSERT OR REPLACE INTO managed VALUES(?,?)").run(id, JSON.stringify(lock));
}
function fingerprint(profile: string, launcher: string) {
	try {
		const path = join(profile, "pi-pal/launcher.json"),
			config = lstatSync(path);
		if (!config.isFile() || config.uid !== process.getuid?.() || config.mode & 0o022) throw unsupported();
		const allow = JSON.parse(readFileSync(path, "utf8"));
		if (allow.exclusive !== true || allow.launcher !== launcher || realpathSync(launcher) !== launcher)
			throw unsupported();
		const file = statSync(launcher, { bigint: true });
		if (!file.isFile() || !(file.mode & 0o111n) || file.mode & 0o022n) throw unsupported();
		return `${file.dev}:${file.ino}:${file.ctimeNs}`;
	} catch {
		throw unsupported();
	}
}
function valid(profile: string, spec: Spec) {
	try {
		return realpathSync(spec.cwd) === spec.cwd && fingerprint(profile, spec.launcher) === spec.fingerprint;
	} catch {
		return false;
	}
}
function matching(lock: Lock, terminal: Terminal) {
	return (
		terminal.keep === false &&
		terminal.cwd === lock.spec.cwd &&
		token(terminal) === lock.terminal &&
		terminal.pid === lock.wrapper
	);
}
function conflict(all: Terminal[], id: string, parent: string | undefined, own?: string, file?: string) {
	return all.some(
		(t) =>
			t.state === "live" &&
			t.address !== own &&
			((t.watchdog && t.parent === parent) ||
				t.piSession === id ||
				t.sessionLabel === id ||
				t.sessionArg === id ||
				(file && t.sessionArg === file)),
	);
}
function sameProcess(lock: Lock) {
	return lock.nonce === process.env.PI_PAL_INTENT && lock.child === process.pid && lock.wrapper === process.ppid;
}
export function checkCaller(db: DatabaseSync, id: string, generation: number, inPi: boolean) {
	const lock = load(db, id);
	if (
		lock &&
		(!lock.bound ||
			lock.generation !== generation ||
			lock.nonce !== process.env.PI_PAL_INTENT ||
			!lock.child ||
			gone(lock.child) ||
			(inPi && !sameProcess(lock)))
	)
		throw new PalError("IDENTITY", "Caller does not own this managed session");
}
function exited(lock: Lock) {
	return !!lock.child && gone(lock.child) && gone(lock.wrapper);
}
export function requireManaged(
	db: DatabaseSync,
	id: string,
	generation: number,
	parent: Terminal,
	child: Terminal,
	profile: string,
) {
	const lock = load(db, id);
	if (
		!lock?.bound ||
		lock.generation !== generation ||
		lock.conflict ||
		lock.pending ||
		!matching(lock, child) ||
		lock.parent !== token(parent) ||
		!valid(profile, lock.spec) ||
		!lock.child ||
		gone(lock.child) ||
		gone(lock.wrapper)
	)
		throw unsupported();
}
export function detectBypass(store: Store, id: string) {
	const bad = store.write((db) => {
		const lock = load(db, id);
		if (lock && !sameProcess(lock)) {
			lock.conflict = true;
			save(db, id, lock);
			return true;
		}
		const nonce = process.env.PI_PAL_INTENT;
		if (nonce && !lock) {
			db.prepare(
				"UPDATE managed SET lock=json_set(lock,'$.conflict',1) WHERE json_extract(lock,'$.nonce')=? AND json_extract(lock,'$.child')=?",
			).run(nonce, process.pid);
			return true;
		}
		return lock ? false : undefined;
	});
	if (bad) throw denied("Unmanaged or conflicting Pi session; recovery disabled");
	return bad === false;
}
function authorize(db: DatabaseSync, lock: Lock, intent: Intent) {
	const task = db.prepare("SELECT * FROM tasks WHERE id=?").get(intent.task);
	if (
		!task ||
		task.owner_id !== intent.owner ||
		task.recovery !== intent.mode ||
		task.state !== "interrupted" ||
		task.generation !== lock.generation
	)
		throw denied("Assignment changed");
	return String(task.worker_id);
}
export function bindManaged(
	db: DatabaseSync,
	id: string,
	binding: Binding,
	terminal: Terminal,
	parent: Terminal | undefined,
	runtime: Runtime | undefined,
	profile: string,
) {
	const lock = load(db, id);
	if (!lock) {
		if (process.env.PI_PAL_INTENT) throw denied("Missing launch lock");
		return;
	}
	const { spec, restart } = lock;
	if (
		!sameProcess(lock) ||
		!matching(lock, terminal) ||
		!runtime ||
		(!lock.bound &&
			(lock.conflict ||
				runtime.cwd !== spec.cwd ||
				runtime.model !== spec.model ||
				runtime.thinking !== spec.thinking ||
				!valid(profile, spec))) ||
		(binding.generation !== lock.generation + 1 && !(lock.bound && binding.generation === lock.generation))
	)
		throw denied("Launcher, session, generation or Pi settings changed");
	if (lock.bound) {
		if (lock.generation !== binding.generation) {
			lock.generation = binding.generation;
			lock.conflict = true;
			save(db, id, lock);
		}
		return;
	}
	if (restart) {
		if (
			(restart.address && restart.address !== terminal.address) ||
			parent?.state !== "live" ||
			token(parent) !== restart.parent ||
			requireCurrent(db, binding).parentId !== restart.owner ||
			authorize(db, lock, restart) !== binding.agentId
		)
			throw denied("Recovery owner changed");
		const row = db.prepare("SELECT generation FROM agents WHERE id=?").get(restart.owner);
		const owner = requireCurrent(db, { agentId: restart.owner, generation: Number(row?.generation) });
		if (owner.terminal !== restart.parent || parent.piSession !== owner.sessionId)
			throw denied("Recovery owner no longer online");
		db.prepare("UPDATE tasks SET generation=?,state='running' WHERE id=?").run(binding.generation, restart.task);
		restart.through = Number(db.prepare("SELECT max(rowid) AS latest FROM messages").get()?.latest ?? 0);
	}
	if (!restart && lock.generation) {
		const task = db
			.prepare(
				"SELECT * FROM tasks WHERE worker_id=? AND generation=? AND state IN ('running','blocked','interrupted')",
			)
			.get(binding.agentId, lock.generation);
		if (
			task &&
			parent?.state === "live" &&
			parent.piSession &&
			requireCurrent(db, binding).parentId === task.owner_id &&
			db
				.prepare(
					"SELECT 1 FROM agents a JOIN bindings b ON a.id=b.agent_id AND a.generation=b.generation WHERE a.id=? AND a.session_id=? AND json_extract(b.identity,'$.terminal')=? AND json_extract(b.identity,'$.active')=1",
				)
				.get(task.owner_id, parent.piSession, token(parent))
		) {
			db.prepare(
				"UPDATE tasks SET generation=?, state=CASE WHEN state='interrupted' THEN 'running' ELSE state END WHERE id=?",
			).run(binding.generation, task.id);
		}
	}
	lock.generation = binding.generation;
	lock.bound = true;
	save(db, id, lock);
}
export function recoveryMode(store: Store, id: string) {
	return store.write((db) => {
		const restart = load(db, id)?.restart;
		return { mode: restart?.mode ?? ("manual" as const), through: restart?.through };
	});
}
export async function continueTask(
	store: Store,
	backend: Backend,
	binding: Binding,
	runtime: () => Runtime,
	send: (prompt: string) => void,
	ready: () => boolean,
) {
	const row = store.write((db) => requireCurrent(db, binding));
	const all = await backend.list();
	const prompt = store.write((db) => {
		requireCurrent(db, binding);
		const lock = load(db, row.sessionId),
			intent = lock?.restart;
		if (!lock || !sameProcess(lock) || lock.conflict || lock.prompted || intent?.mode !== "continue") return;
		if (conflict(all, row.sessionId, all.find((t) => token(t) === intent.parent)?.address, row.address, row.file)) {
			lock.conflict = true;
			save(db, row.sessionId, lock);
			return;
		}
		const task = db.prepare("SELECT * FROM tasks WHERE id=?").get(intent.task);
		const terminal = all.find((t) => t.address === row.address),
			parent = all.find((t) => token(t) === intent.parent);
		const owner = db.prepare("SELECT generation FROM agents WHERE id=?").get(intent.owner);
		const live = requireCurrent(db, { agentId: intent.owner, generation: Number(owner?.generation) });
		const current = runtime();
		if (
			task?.state !== "running" ||
			task.recovery !== intent.mode ||
			task.generation !== binding.generation ||
			task.owner_id !== intent.owner ||
			task.worker_id !== binding.agentId ||
			!terminal ||
			terminal.state !== "live" ||
			!matching(lock, terminal) ||
			terminal.piSession !== row.sessionId ||
			!parent ||
			terminal.parent !== parent.address ||
			parent.state !== "live" ||
			parent.piSession !== live.sessionId ||
			live.terminal !== intent.parent ||
			current.cwd !== lock.spec.cwd ||
			current.model !== lock.spec.model ||
			current.thinking !== lock.spec.thinking ||
			!valid(store.profileDir, lock.spec)
		)
			return;
		verifyFile(store.profileDir, { sessionId: row.sessionId, sessionFile: row.file });
		if (!ready()) throw denied("Session is busy or changed");
		lock.prompted = true;
		save(db, row.sessionId, lock);
		return `Recovery of task ${intent.task}: first check external results and current task status. Never replay interrupted tools automatically. Continue only verified outstanding work; stop and report any uncertainty.`;
	});
	if (prompt) send(prompt);
}

function assignment(db: DatabaseSync, agent: string, actor?: Binding) {
	const task = db.prepare("SELECT * FROM tasks WHERE worker_id=? ORDER BY rowid DESC LIMIT 1").get(agent);
	if (actor) {
		requireCurrent(db, actor);
		if (task?.owner_id !== actor.agentId) throw new PalError("IDENTITY", "Not the task owner");
	}
	if (!task || (task.state !== "running" && task.state !== "interrupted")) return;
	const worker = requireCurrent(db, { agentId: agent, generation: Number(task.generation) });
	const owner = db.prepare("SELECT generation FROM agents WHERE id=?").get(task.owner_id);
	const parent = requireCurrent(db, { agentId: String(task.owner_id), generation: Number(owner?.generation) });
	return { task, worker, parent, lock: load(db, worker.sessionId) };
}
export async function recover(store: Store, backend: Backend, agent: string, apply: boolean, actor?: Binding) {
	const blocked = (reason: string) => ({ agentId: agent, reason, launched: false });
	let state: ReturnType<typeof assignment>;
	try {
		state = store.write((db) => assignment(db, agent, actor));
	} catch (error) {
		if (error instanceof PalError && error.code === "STALE") return blocked("Binding inactive or conflicting");
		throw error;
	}
	if (!state) return blocked("No recoverable task");
	const { worker, parent, task, lock } = state;
	const mode = task.recovery;
	if (mode !== "resume" && mode !== "continue") {
		const terminal = await backend.inspect(worker.address);
		return blocked(`detect only: ${terminal && token(terminal) === worker.terminal ? terminal.state : "unknown"}`);
	}
	if (lock?.pending) return blocked("Outstanding launch intent; inspect HC before taking action");
	if (
		!backend.launchResume ||
		!lock?.bound ||
		lock.conflict ||
		!lock.failed ||
		lock.generation !== worker.generation ||
		lock.parent !== parent.terminal ||
		worker.parentId !== parent.agentId ||
		!exited(lock) ||
		!valid(store.profileDir, lock.spec)
	)
		return blocked("No exclusive verified crash; check launcher, ownership and both processes");
	const [old, all] = await Promise.all([backend.inspect(worker.address), backend.list()]);
	if (all.some((t) => t.watchdog && t.parent === parent.address && t.state === "live"))
		return blocked("External restart authority");
	if (conflict(all, worker.sessionId, parent.address, undefined, worker.file)) {
		if (apply)
			store.write((db) => {
				const current = load(db, worker.sessionId);
				if (current?.nonce === lock.nonce) {
					current.conflict = true;
					save(db, worker.sessionId, current);
				}
			});
		return blocked("Conflicting HC session or restart authority");
	}
	const owner = all.find((t) => t.address === parent.address);
	if (
		old?.state !== "finished" ||
		old.reason !== "exited" ||
		old.exitCode !== 1 ||
		!matching(lock, old) ||
		old.parent !== parent.address ||
		!owner ||
		owner.state !== "live" ||
		owner.piSession !== parent.sessionId ||
		token(owner) !== parent.terminal
	)
		return blocked("HC crash, parent or exclusive authority unverified");
	verifyFile(store.profileDir, { sessionId: worker.sessionId, sessionFile: worker.file });
	verifyFile(store.profileDir, { sessionId: parent.sessionId, sessionFile: parent.file });
	if (!apply) return blocked(`Eligible for ${mode}; --apply required`);
	const intent: Intent = {
		id: randomUUID(),
		task: String(task.id),
		owner: parent.agentId,
		parent: parent.terminal,
		mode,
	};
	const reserved = store.write((db) => {
		const latest = assignment(db, agent, actor);
		if (
			!latest ||
			latest.task.id !== task.id ||
			latest.parent.terminal !== parent.terminal ||
			latest.worker.terminal !== worker.terminal ||
			JSON.stringify(latest.lock) !== JSON.stringify(lock) ||
			!exited(lock)
		)
			return false;
		lock.pending = intent;
		save(db, worker.sessionId, lock);
		db.prepare("UPDATE tasks SET state='interrupted' WHERE id=?").run(task.id);
		return true;
	});
	if (!reserved) return blocked("Assignment or launch intent changed");
	const address = await backend.launchResume({
		parent: parent.address,
		cwd: lock.spec.cwd,
		profileDir: store.profileDir,
		sessionId: worker.sessionId,
		intent: intent.id,
	});
	if (address)
		store.write((db) => {
			const current = load(db, worker.sessionId);
			if (!current) return;
			if (current.pending?.id === intent.id) current.pending.address = address;
			else if (current.restart?.id === intent.id && JSON.parse(current.terminal)[0] !== address)
				current.conflict = true;
			else return;
			save(db, worker.sessionId, current);
		});
	return {
		agentId: agent,
		reason: address ? "Awaiting verified handoff" : "Launch result unknown; inspect intent",
		launched: !!address,
		address,
	};
}

export async function runManaged(store: Store, backend: Backend, id: string, args: string[], intent?: string) {
	const address = process.env.HC_TERMINAL_ID;
	if (!address || !backend.label || !/^([0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(id)) throw unsupported();
	const before = store.write((db) => load(db, id));
	if (
		(intent !== undefined && (!intent || before?.conflict || before?.pending?.id !== intent)) ||
		(before && !exited(before))
	)
		throw denied("Session lock or intent unresolved");
	const [launcher, m, model, h, thinking] = args;
	if (
		!intent &&
		(args.length !== 5 ||
			m !== "--model" ||
			h !== "--thinking" ||
			!/^\w[\w.-]*\/[\w.:/-]+$/.test(model) ||
			!/^(off|minimal|low|medium|high|xhigh|max)$/.test(thinking))
	)
		throw unsupported();
	const spec = intent
		? before?.spec
		: { launcher, model, thinking, cwd: process.cwd(), fingerprint: fingerprint(store.profileDir, launcher) };
	if (!spec || spec.cwd !== process.cwd() || !valid(store.profileDir, spec) || (before && before.spec.cwd !== spec.cwd))
		throw unsupported();
	const all = await backend.list(),
		terminal = all.find((t) => t.address === address),
		parent = all.find((t) => t.address === terminal?.parent);
	if (
		terminal?.state !== "live" ||
		terminal.pid !== process.pid ||
		terminal.keep !== false ||
		terminal.cwd !== spec.cwd ||
		conflict(all, id, terminal.parent, address)
	)
		throw denied("Cannot verify exclusive HC launcher");
	const restart = intent ? before?.pending : undefined;
	if (
		restart &&
		((restart.address && restart.address !== address) ||
			!parent ||
			token(parent) !== restart.parent ||
			parent.state !== "live")
	)
		throw denied("Parent changed");
	const lock: Lock = {
		spec,
		wrapper: process.pid,
		terminal: token(terminal),
		parent: parent && token(parent),
		nonce: randomUUID(),
		generation: before?.generation ?? 0,
		restart,
	};
	const file = store.write((db) => {
		const latest = load(db, id);
		if (latest?.pending?.address === address && before?.pending) before.pending.address = address;
		if (JSON.stringify(latest) !== JSON.stringify(before) || (before && !exited(before)))
			throw denied("Concurrent launcher");
		if (
			!intent &&
			before?.pending &&
			!db.prepare("SELECT 1 FROM tasks WHERE id=? AND state IN ('completed','cancelled')").get(before.pending.task)
		)
			throw denied("Unresolved restart intent; cancel the task before manual takeover");
		const agent = db.prepare("SELECT * FROM agents WHERE session_id=?").get(id);
		if ((agent?.generation ?? 0) !== lock.generation || (restart && authorize(db, lock, restart) !== agent?.id))
			throw denied("Unverified session or generation");
		save(db, id, lock);
		return agent?.session_file;
	});
	let spawning = false;
	let child: ReturnType<typeof spawn>;
	try {
		await backend.label(address, id);
		const session = file ? verifyFile(store.profileDir, { sessionId: id, sessionFile: String(file) }) : undefined;
		if (
			!session &&
			readdirSync(store.profileDir).includes("sessions") &&
			readdirSync(join(store.profileDir, "sessions"), { recursive: true }).some((path) => path.includes(id))
		)
			throw denied("Session already exists");
		child = store.write((db) => {
			const current = load(db, id);
			if (current?.nonce !== lock.nonce || current.conflict) throw denied("Launch lock changed");
			if (restart) {
				authorize(db, lock, restart);
				const owner = db.prepare("SELECT generation FROM agents WHERE id=?").get(restart.owner);
				const live = requireCurrent(db, { agentId: restart.owner, generation: Number(owner?.generation) });
				if (live.terminal !== restart.parent || parent?.piSession !== live.sessionId) throw denied("Owner changed");
			}
			if (!valid(store.profileDir, spec)) throw unsupported();
			const pi = spawn(
				spec.launcher,
				[
					"--model",
					spec.model,
					"--thinking",
					spec.thinking,
					...(session ? ["--session", session] : ["--session-id", id]),
				],
				{
					stdio: "inherit",
					env: { ...process.env, PI_CODING_AGENT_DIR: store.profileDir, PI_PAL_INTENT: lock.nonce, PI_WATCHD: "0" },
				},
			);
			if (!pi.pid) {
				pi.once("error", () => {});
				throw denied("Cannot start trusted launcher");
			}
			spawning = true;
			lock.child = pi.pid;
			save(db, id, lock);
			return pi;
		});
	} catch (error) {
		if (!spawning)
			store.write((db) => {
				const current = load(db, id);
				if (current?.nonce !== lock.nonce || current.child) return;
				if (before) {
					if (current.conflict) before.conflict = true;
					save(db, id, before);
				} else db.prepare("DELETE FROM managed WHERE session_id=?").run(id);
			});
		throw error;
	}
	const failed = await new Promise<boolean>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, signal) =>
			resolve(code === 1 || signal === "SIGKILL" || signal === "SIGABRT" || signal === "SIGSEGV"),
		);
	});
	if (failed) {
		store.write((db) => {
			const current = load(db, id);
			if (current?.nonce === lock.nonce) {
				current.failed = true;
				save(db, id, current);
			}
		});
		throw denied("Managed Pi exited unexpectedly");
	}
	return { sessionId: id };
}
