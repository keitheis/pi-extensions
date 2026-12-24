import type { DatabaseSync } from "node:sqlite";
import type { Binding } from "./backend.ts";
import { PalError } from "./error.ts";
import { requireCurrent } from "./registry.ts";
import type { Store } from "./store.ts";

const messages = `SELECT m.id AS messageId,m.state,r.status,r.late,r.worker_id AS workerId,r.task_id AS taskId,t.ack`;
const recipient = `FROM messages m JOIN reports r ON r.id=m.report_id JOIN tasks t ON t.id=r.task_id WHERE m.recipient_id=?`;
function read(db: DatabaseSync, id: string, messageId: string) {
	const row = db.prepare(`${messages},r.body ${recipient} AND m.id=?`).get(id, messageId);
	if (!row) throw new PalError("IDENTITY", "Message not found for this recipient");
	return row;
}
export function acknowledge(db: DatabaseSync, id: string, messageId: string) {
	const row = read(db, id, messageId);
	if (row.state === "delivered") {
		db.prepare("UPDATE receipts SET acknowledged_at=? WHERE message_id=?").run(Date.now(), messageId);
		db.prepare("UPDATE messages SET state='acknowledged' WHERE id=?").run(messageId);
	} else if (row.state !== "acknowledged") throw new PalError("CONFLICT", "Message is not delivered");
	return { state: "acknowledged" };
}
export function mailbox(store: Store, actor: Binding) {
	function access<T>(fn: (db: DatabaseSync, id: string) => T extends PromiseLike<unknown> ? never : T) {
		return store.write<T>((db) => {
			requireCurrent(db, actor);
			return fn(db, actor.agentId);
		});
	}
	return {
		list: () => access((db, id) => db.prepare(`${messages} ${recipient} ORDER BY m.rowid`).all(id)),
		pendingCounts: () =>
			access((db) =>
				db
					.prepare(
						`SELECT a.session_id AS sessionId,count(*) AS count FROM messages m JOIN agents a ON a.id=m.recipient_id WHERE state!='acknowledged' GROUP BY a.id`,
					)
					.all()
					.map((row) => ({ ...row })),
			),
		read: (messageId: string) => access((db, id) => read(db, id, messageId)),
		ack: (messageId: string) => access((db, id) => acknowledge(db, id, messageId)),
		open: (messageId: string, leaf: string) =>
			access((db, id) => {
				const row = read(db, id, messageId);
				if (row.state === "delivered")
					db.prepare("INSERT OR REPLACE INTO opened(message_id,leaf) VALUES(?,?)").run(messageId, leaf);
				return row;
			}),
	};
}
