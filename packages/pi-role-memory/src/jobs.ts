import { randomUUID } from "node:crypto";
import { type Draft, references, type Store, summary } from "./store.ts";

type Checkpoint = { summary: string; sourceRefs: string[] };
type Trigger = "task" | "weekly";
type Job = {
	id: string;
	attempt: number;
	task: string;
	trigger: Trigger;
	input: string;
	revision: number;
	lease: number;
	model: string;
};
export type Review = { proposals: (Draft & { id?: string; version?: number })[]; suggestion?: string; usage?: unknown };
type Infer = (model: string, trigger: Trigger, input: unknown) => Promise<Review>;

export class Jobs {
	readonly store: Store;
	constructor(store: Store) {
		this.store = store;
	}
	get db() {
		return this.store.db;
	}
	observe(kind: string, detail: unknown) {
		this.db.prepare("INSERT INTO observations VALUES(?,?,?)").run(this.store.clock(), kind, JSON.stringify(detail));
	}
	stats() {
		const count = (condition: string) =>
			Number(this.db.prepare(`SELECT count(*) n FROM memory_events WHERE ${condition}`).get()?.n);
		const outcomes = this.db
			.prepare(
				"SELECT count(*) n,sum(json_extract(detail,'$.repeated')) repeated FROM observations WHERE kind='outcome'",
			)
			.get();
		const daily = this.db
			.prepare(`SELECT date(at/1000,'unixepoch') day,kind,count(*) n,sum(json_extract(detail,'$.usage.totalTokens')) tokens,
 sum(json_extract(detail,'$.usage.cost.total')) cost,sum(json_extract(detail,'$.latency')) latency FROM observations GROUP BY day,kind ORDER BY day DESC LIMIT 40`)
			.all();
		return {
			pending: count("state IN ('pending','running')"),
			failed: count("state='failed'"),
			errors: this.db.prepare("SELECT id,error,attempt FROM memory_events WHERE error IS NOT NULL LIMIT 10").all(),
			last: this.db
				.prepare(
					"SELECT finished,result FROM memory_events WHERE trigger='weekly' AND state='done' ORDER BY finished DESC LIMIT 1",
				)
				.get(),
			recurrence: outcomes?.n ? { numerator: outcomes.repeated, denominator: outcomes.n } : "unevaluated",
			daily,
		};
	}
	checkpoint(task: string, key: string, data: Checkpoint) {
		return this.enqueue("task", summary(task, 120), summary(key, 120), {
			summary: summary(data.summary),
			sourceRefs: references(data.sourceRefs),
		});
	}
	private enqueue(trigger: Trigger, task: string, key: string, value: unknown) {
		const unique = JSON.stringify([trigger, task, key]),
			input = JSON.stringify(value);
		return this.store.atomic(() => {
			const existing = this.db.prepare("SELECT id,input FROM memory_events WHERE event_key=?").get(unique);
			if (existing) {
				if (trigger === "task" && existing.input !== input) throw Error("Checkpoint key conflict");
				return String(existing.id);
			}
			const id = randomUUID();
			this.db
				.prepare("INSERT INTO memory_events(id,event_key,task,trigger,input,created) VALUES(?,?,?,?,?,?)")
				.run(id, unique, task, trigger, input, this.store.clock());
			return id;
		});
	}
	schedule(manual = false) {
		const now = this.store.clock();
		const monday = Math.floor((now + 3 * 86400000) / 604800000);
		const changed = this.db
			.prepare(`SELECT 1 FROM memory_events WHERE trigger='task' AND state='done' AND finished>coalesce((SELECT max(created) FROM memory_events WHERE trigger='weekly'),0)
 UNION ALL SELECT 1 FROM memory_versions WHERE recorded_at>coalesce((SELECT max(created) FROM memory_events WHERE trigger='weekly'),0) LIMIT 1`)
			.get();
		if (changed || manual) this.enqueue("weekly", "", manual ? randomUUID() : String(monday), { week: monday });
	}
	cancel(task: string) {
		this.db
			.prepare(
				"UPDATE memory_events SET state='cancelled' WHERE task=? AND trigger='task' AND state IN ('pending','running','failed')",
			)
			.run(summary(task));
	}
	retry(id: string) {
		if (
			!this.db
				.prepare("UPDATE memory_events SET state='pending',retry=0,attempt=0,error=NULL WHERE id=? AND state='failed'")
				.run(id).changes
		)
			throw Error("Failed event not found");
	}
	private revision() {
		return Number(this.db.prepare("SELECT coalesce(max(row),0) n FROM memory_versions").get()?.n);
	}
	private claim(models: Partial<Record<Trigger, string>>) {
		return this.store.atomic(() => {
			const now = this.store.clock();
			if (this.db.prepare("SELECT 1 FROM memory_events WHERE state='running' AND lease>?").get(now)) return;
			this.db
				.prepare(
					"UPDATE memory_events SET state=CASE WHEN attempt>=3 THEN 'failed' ELSE 'pending' END,error='Lease expired' WHERE state='running' AND lease<=?",
				)
				.run(now);
			this.schedule();
			const row = this.db
				.prepare(`SELECT * FROM memory_events WHERE state='pending' AND retry<=? AND
 ((trigger='task' AND ?) OR (trigger='weekly' AND ?)) ORDER BY trigger,rowid LIMIT 1`)
				.get(now, Number(!!models.task), Number(!!models.weekly));
			if (!row) return;
			return this.db
				.prepare(
					`UPDATE memory_events SET state='running',attempt=attempt+1,lease=?,revision=?,model=? WHERE id=? RETURNING *`,
				)
				.get(now + 120000, this.revision(), models[row.trigger as Trigger] ?? "", row.id) as Job;
		});
	}
	private owns(job: Job) {
		return (
			this.db.isOpen &&
			this.db
				.prepare("SELECT 1 FROM memory_events WHERE id=? AND attempt=? AND lease=? AND lease>? AND state='running'")
				.get(job.id, job.attempt, job.lease, this.store.clock())
		);
	}
	private active?: Job;
	release() {
		const job = this.active;
		if (job)
			this.db
				.prepare(
					"UPDATE memory_events SET state='pending',attempt=attempt-1 WHERE id=? AND attempt=? AND lease=? AND state='running'",
				)
				.run(job.id, job.attempt, job.lease);
	}
	async run(models: Partial<Record<Trigger, string>>, infer: Infer) {
		const job = this.claim(models);
		if (!job) return false;
		this.active = job;
		const start = this.store.clock();
		try {
			const weekly = job.trigger === "weekly";
			const input = JSON.parse(job.input);
			const events = weekly
				? this.db
						.prepare(
							"SELECT input FROM memory_events WHERE state='done' AND trigger='task' ORDER BY finished DESC LIMIT 20",
						)
						.all()
						.map((r) => JSON.parse(String(r.input)))
				: [input];
			const allowed = new Set(events.flatMap((e) => e.sourceRefs));
			const review = await infer(job.model, job.trigger, {
				taskId: job.task,
				events,
				memories: this.store
					.search("", true)
					.filter((m) => ["active", "disputed"].includes(m.status))
					.slice(0, 20),
				stats: weekly ? this.stats() : undefined,
			});
			if (!this.db.isOpen) return false;
			this.store.atomic(() => {
				if (!this.owns(job)) return;
				if (job.revision !== this.revision()) {
					this.db.prepare("UPDATE memory_events SET state='pending',attempt=attempt-1 WHERE id=?").run(job.id);
					return;
				}
				if (!Array.isArray(review.proposals) || review.proposals.length > 5) throw Error("Invalid proposals");
				const saved = [];
				for (const p of review.proposals) {
					const refs = references(p.refs);
					if (!refs.every((r) => allowed.has(r))) throw Error("Unverified evidence");

					const { content, kind, reason, scope } = p;
					if (p.counter === true) {
						if (!p.id || !p.version) throw Error("Counterexample requires target");
						const target = this.store.read(p.id)[0];
						saved.push(
							this.store.update(
								p.id,
								p.version,
								{ kind: target.kind, scope: target.scope, content: target.content, reason, refs, counter: true },
								"reflection",
							),
						);
						continue;
					}
					saved.push(this.store.save({ content, kind, reason, scope, refs }, "reflection"));
				}
				const now = this.store.clock();
				const result = {
					saved,
					suggestion: weekly ? summary(review.suggestion ?? "none") : undefined,
					recurrence: weekly ? this.stats().recurrence : undefined,
				};
				this.db
					.prepare("UPDATE memory_events SET state='done',finished=?,result=?,usage=?,error=NULL WHERE id=?")
					.run(now, JSON.stringify(result), JSON.stringify(review.usage ?? null), job.id);
				this.observe(job.trigger, { id: job.id, model: job.model, latency: now - start, usage: review.usage });
			});
		} catch (e) {
			if (!this.db.isOpen) return false;
			this.store.atomic(() => {
				if (!this.owns(job)) return;
				const reason =
					e instanceof SyntaxError
						? "Invalid model JSON"
						: e instanceof Error &&
								[
									"Invalid proposals",
									"Unverified evidence",
									"Model not available",
									"Duplicate memory",
									"Withdrawn evidence",
									"Counterexample requires target",
								].includes(e.message)
							? e.message
							: "Inference or validation failed";
				this.db
					.prepare("UPDATE memory_events SET state=?,retry=?,error=? WHERE id=?")
					.run(job.attempt >= 3 ? "failed" : "pending", this.store.clock() + 30000 * 2 ** job.attempt, reason, job.id);
				this.observe("failure", { id: job.id, model: job.model, reason });
			});
		}
		this.active = undefined;
		return true;
	}
}
