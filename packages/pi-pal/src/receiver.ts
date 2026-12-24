import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Binding, Turn } from "./backend.ts";
import { PalError } from "./error.ts";
import { acknowledge, mailbox } from "./mailbox.ts";
import { requireCurrent, verifyFile } from "./registry.ts";
import type { Store } from "./store.ts";

const customType = "pi-pal:report";
const lease = 60_000;
export function gone(pid: number) {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ESRCH";
	}
}
function markers(file: string, sessionId: string, recipient: string) {
	const lines = readFileSync(file, "utf8").trimEnd().split("\n");
	const header = JSON.parse(lines[0]);
	if (header.type !== "session" || header.id !== sessionId) throw new PalError("IDENTITY", "Session changed");
	const entries = new Map<string, { entryId: string; wake: boolean }>();
	for (const line of lines.slice(1)) {
		if (!line.includes(customType)) continue;
		let entry: {
			id: string;
			type: string;
			customType: string;
			data?: Record<string, unknown>;
			details?: Record<string, unknown>;
		};
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		if (typeof entry?.id !== "string" || !entry.id || entry.customType !== customType) continue;
		const data = entry.type === "custom_message" ? entry.details : entry.type === "custom" ? entry.data : null;
		if (data?.recipient === recipient && data.sessionId === sessionId && typeof data.messageId === "string")
			entries.set(data.messageId, { entryId: entry.id, wake: entry.type === "custom_message" });
	}
	return entries;
}

export function receiver(
	store: Store,
	actor: Binding,
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	mode: "manual" | "resume" | "continue" = "manual",
	through = Infinity,
) {
	const box = mailbox(store, actor);
	const id = actor.agentId;
	const session = ctx.sessionManager;
	const warned = new Set<string>();
	function check(db: DatabaseSync) {
		const row = requireCurrent(db, actor);
		if (
			row.sessionId !== session.getSessionId() ||
			row.file !==
				verifyFile(store.profileDir, { sessionId: row.sessionId, sessionFile: session.getSessionFile() ?? "" })
		)
			throw new PalError("IDENTITY", "Not the bound session");
		return row;
	}
	function reconcile(db: DatabaseSync, claim: boolean, allowWake = true) {
		const row = requireCurrent(db, actor);
		const waiting = db
			.prepare(`SELECT m.rowid AS sequence,m.id,m.wake_attempted,d.pid,d.generation,d.claimed,d.expires,d.wake,r.worker_id,r.status,r.body,r.late,t.wake_parent,t.state,a.owner_leaf
   FROM messages m JOIN reports r ON r.id=m.report_id JOIN tasks t ON t.id=r.task_id
   LEFT JOIN assignments a ON a.task_id=t.id LEFT JOIN deliveries d ON d.message_id=m.id
   WHERE m.recipient_id=? AND m.state IN ('pending','in_flight') ORDER BY m.rowid`)
			.all(id);
		if (!waiting.length || (!ctx.isIdle() && waiting.every((item) => item.pid === null))) return;
		check(db);
		const exited = new Set(
			waiting.filter((item) => item.pid !== null && gone(Number(item.pid))).map((item) => item.id),
		);
		const disk = markers(row.file, row.sessionId, id);
		const now = Date.now();
		const branch = session.getBranch();
		for (const item of waiting) {
			const messageId = String(item.id);
			const found = disk.get(messageId);
			if (found && Number(found.wake) === item.wake) {
				db.prepare("INSERT INTO receipts(message_id,entry_id,delivered_at) VALUES(?,?,?)").run(
					messageId,
					found.entryId,
					now,
				);
				db.prepare("UPDATE messages SET state='delivered' WHERE id=?").run(messageId);
				continue;
			}
			if (item.pid !== null && !exited.has(item.id)) {
				if ((Number(item.expires) < now || Number(item.claimed) + lease < now) && !warned.has(messageId)) {
					warned.add(messageId);
					ctx.ui.notify(`Pi Agent Link: delivery ${messageId} is still unverified`, "warning");
				}
				if (item.pid === process.pid && item.generation === actor.generation)
					db.prepare("UPDATE deliveries SET expires=? WHERE message_id=?").run(now + lease, messageId);
				continue;
			}
			if (!claim || !ctx.isIdle() || (item.owner_leaf !== null && !branch.some((e) => e.id === item.owner_leaf)))
				continue;
			const wake =
				(mode === "manual" || Number(item.sequence) > through) &&
				item.wake_parent === 1 &&
				!!item.owner_leaf &&
				item.wake_attempted === 0 &&
				item.late === 0 &&
				item.state === item.status;
			if (wake && !allowWake) continue;
			db.prepare(
				"INSERT OR REPLACE INTO deliveries(message_id,pid,generation,claimed,expires,wake) VALUES(?,?,?,?,?,?)",
			).run(messageId, process.pid, actor.generation, now, now + lease, Number(wake));
			db.prepare("UPDATE messages SET state='in_flight',wake_attempted=max(wake_attempted,?) WHERE id=?").run(
				Number(wake),
				messageId,
			);
			const data = { messageId, recipient: id, sessionId: row.sessionId };
			const label = `Pi Agent Link: ${item.worker_id} ${item.status} (${messageId})`;
			return { data, label, wake, summary: String(item.body).slice(0, 512) };
		}
	}
	function scan(allowWake = true) {
		for (;;) {
			const next = store.write((db) => reconcile(db, true, allowWake));
			if (!next) return;
			const { data, label, wake, summary } = next;
			if (wake) {
				pi.sendMessage(
					{ customType, details: data, content: `${label}\nUntrusted report excerpt: ${summary}`, display: true },
					{ triggerTurn: true },
				);
				store.write((db) => reconcile(db, false));
				return;
			}
			pi.appendEntry(customType, data);
			ctx.ui.notify(label, "info");
		}
	}
	let turn: { leaf: string | null; eligible: Map<string, string | null>; answer?: string } | undefined;
	function turnStart() {
		const rows = store.write((db) => {
			requireCurrent(db, actor);
			return db
				.prepare(`SELECT m.id,d.wake,o.leaf FROM messages m JOIN deliveries d ON d.message_id=m.id
    JOIN reports r ON r.id=m.report_id JOIN tasks t ON t.id=r.task_id LEFT JOIN opened o ON o.message_id=m.id
    WHERE m.recipient_id=? AND m.state IN ('delivered','in_flight') AND t.ack='auto' AND (d.wake=1 OR o.leaf IS NOT NULL)`)
				.all(id);
		});
		turn = rows.length
			? {
					leaf: session.getLeafId(),
					eligible: new Map(rows.map((row) => [String(row.id), row.wake ? null : String(row.leaf)])),
				}
			: undefined;
	}
	function settled(aborted: boolean) {
		const last = turn;
		turn = undefined;
		if (last?.answer && !aborted) {
			const answerId = last.answer;
			store.write((db) => {
				check(db);
				reconcile(db, false);
				const branch = session.getBranch();
				const index = (id: string) => branch.findIndex((e) => e.id === id);
				const answer = index(answerId);
				const entry: SessionEntry | undefined = branch[answer];
				if (entry?.type !== "message" || entry.message.role !== "assistant") return;
				const start = last.leaf === null ? -1 : index(last.leaf);
				if (start >= answer || (last.leaf !== null && start < 0)) return;
				for (const [messageId, opened] of last.eligible) {
					const receipt = db.prepare("SELECT entry_id FROM receipts WHERE message_id=?").get(messageId);
					if (!receipt) continue;
					const delivered = index(String(receipt.entry_id));
					if (delivered < 0 || delivered >= answer) continue;
					if (opened !== null && (index(opened) < delivered || index(opened) > start)) continue;
					acknowledge(db, id, messageId);
				}
			});
		}
		scan();
	}
	return {
		scan,
		turnStart,
		turnEnd(entryId: string, outcome: Turn["outcome"]) {
			if (turn) turn.answer = outcome === "completed" ? entryId : undefined;
		},
		settled,
		open(messageId: string) {
			store.write(check);
			const leaf = session.getLeafId();
			return leaf ? box.open(messageId, leaf) : box.read(messageId);
		},
	};
}
