import { setTimeout as delay } from "node:timers/promises";
import type { Backend } from "./backend.ts";
import { PalError } from "./error.ts";
import { gone } from "./receiver.ts";
import { recover } from "./recovery.ts";
import type { Store } from "./store.ts";

export async function daemon(store: Store, backend: Backend, apply: boolean, signal: AbortSignal) {
	store.write((db) => {
		const owner = db.prepare("SELECT pid FROM scheduler").get();
		if (owner && !gone(Number(owner.pid))) throw new PalError("BUSY", "Another scheduler may be active");
		db.prepare("INSERT OR REPLACE INTO scheduler VALUES(1,?)").run(process.pid);
	});
	try {
		while (!signal.aborted) {
			let agents: Record<string, unknown>[];
			try {
				agents = store.write((db) =>
					db
						.prepare(
							"SELECT worker_id FROM tasks WHERE state IN ('running','interrupted') AND recovery IN ('resume','continue')",
						)
						.all(),
				);
			} catch (error) {
				if (!(error instanceof PalError && error.code === "BUSY")) throw error;
				agents = [];
			}
			for (const row of agents) {
				if (signal.aborted) break;
				try {
					await recover(store, backend, String(row.worker_id), apply);
				} catch (error) {
					if (error instanceof PalError && ["SCHEMA", "STORAGE", "SQLITE_UNAVAILABLE"].includes(error.code))
						throw error;
					console.error(
						`Pi Agent Link: deferring recovery of ${row.worker_id} (${error instanceof PalError ? error.code : "HC unavailable"})`,
					);
				}
			}
			await delay(15000, undefined, { signal }).catch((error) => {
				if (!signal.aborted) throw error;
			});
		}
		return { stopped: true };
	} finally {
		store.write((db) => db.prepare("DELETE FROM scheduler WHERE pid=?").run(process.pid));
	}
}
