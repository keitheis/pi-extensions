import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

if (process.env.PI_PAL_E2E === "1")
	test("HC and interactive Pi: offline delivery, task-scoped wakes and managed recovery", async (t) => {
		const dir = realpathSync(mkdtempSync("/tmp/pal-"));
		const env = {
			HOME: dir,
			PATH: process.env.PATH,
			TERM: "xterm-256color",
			HC_SESSION: `pal-${randomUUID()}`,
			XDG_CONFIG_HOME: dir,
			XDG_DATA_HOME: dir,
			XDG_STATE_HOME: dir,
			XDG_CACHE_HOME: dir,
			XDG_RUNTIME_DIR: dir,
			PI_CODING_AGENT_DIR: dir,
		};
		const exec = (cmd: string, ...args: string[]) =>
			execFileSync(cmd, args, { env, cwd: dir, encoding: "utf8", timeout: 15000 });
		const hc = (...args: string[]) => exec("hc", ...args);
		const get = (address: string) => JSON.parse(hc("get", address));
		const screen = (address: string) => hc("read", address).replaceAll(/\s+/g, " ");
		const pi = realpathSync(process.env.PI_PAL_PI ?? resolve(import.meta.dirname, "../../../node_modules/.bin/pi"));
		t.diagnostic(`Pi ${exec(process.execPath, pi, "--version").trim()}, ${hc("--version").trim()}`);
		mkdirSync(join(dir, "herdr-core"), { recursive: true });
		writeFileSync(join(dir, "herdr-core/config.toml"), "notes = false\n");
		const calls: string[] = [];
		const server = createServer(async (req, res) => {
			let body = "";
			for await (const chunk of req) body += chunk;
			calls.push(body);
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			res.end(
				`data: ${JSON.stringify({ id: "test", choices: [{ index: 0, delta: { role: "assistant", content: "PAL-ready" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
			);
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const socket = server.address();
		assert(socket && typeof socket !== "string");
		writeFileSync(
			join(dir, "models.json"),
			JSON.stringify({
				providers: {
					localpal: {
						baseUrl: `http://127.0.0.1:${socket.port}/v1`,
						api: "openai-completions",
						apiKey: "test",
						models: [{ id: "counter" }],
					},
				},
			}),
		);
		const launcher = join(dir, "launch");
		const base = resolve(import.meta.dirname, "..");
		const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
		writeFileSync(
			join(dir, "crash.ts"),
			`export default pi=>pi.registerCommand('crash',{handler:async()=>process.exit(1)})`,
		);
		writeFileSync(
			launcher,
			`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(pi)} --offline -nt -ne -ns -nc -np -e ${quote(join(base, "src/index.ts"))} -e ./crash.ts "$@"\n`,
			{ mode: 0o700 },
		);
		mkdirSync(join(dir, "pi-pal"), { mode: 0o700 });
		writeFileSync(join(dir, "pi-pal/launcher.json"), JSON.stringify({ launcher, exclusive: true }));
		writeFileSync(join(dir, "report.txt"), "snapshot-from-worker");
		let db: DatabaseSync | undefined;
		t.after(() => server.close());
		assert.equal(JSON.parse(hc("server", "status")).live, 0);
		t.after(() => {
			db?.close();
			hc("server", "stop");
			rmSync(dir, { recursive: true, force: true });
		});
		const read = (sql: string, ...args: string[]) => {
			if (!db) {
				const path = join(dir, "pi-pal/state.sqlite");
				if (!existsSync(path)) return;
				const candidate = new DatabaseSync(path, { readOnly: true });
				if (!candidate.prepare("SELECT 1 FROM sqlite_schema WHERE name='agents'").get()) {
					candidate.close();
					return;
				}
				db = candidate;
			}
			return db.prepare(sql).get(...args);
		};
		async function until<T>(a: string, what: string, check: () => T) {
			const end = Date.now() + 25000;
			do {
				const result = check();
				if (result) return result;
				await sleep(150);
			} while (Date.now() < end);
			throw Error(`${a} waiting for ${what}: ${screen(a)} ${JSON.stringify(get(a).status)}`);
		}
		const see = (a: string, s: string) => until(a, s, () => screen(a).includes(s));
		const send = (a: string, text: string) => hc("send", a, text);
		const run = (id: string, parent?: string, flags: string[] = [], managed = false) => {
			const model = ["--model", "localpal/counter", "--thinking", "off"];
			const argv = managed
				? [process.execPath, join(base, "bin/pi-pal.mjs"), "run", "--session", id, "--", launcher, ...model]
				: [launcher, ...model, "--session-id", id];
			const { address } = JSON.parse(
				hc(
					"run",
					"--json",
					"--bg",
					"--no-notify",
					...(parent ? ["--parent", parent] : ["--no-parent"]),
					...flags,
					"--",
					"/usr/bin/env",
					`PI_CODING_AGENT_DIR=${dir}`,
					...argv,
				),
			);
			assert.equal(get(address).parent, parent ?? null);
			return String(address);
		};
		async function ready(a: string, id: string, first = true) {
			await see(a, "counter");
			assert.equal(get(a).state, "live", screen(a));
			if (first) send(a, `seed-${id}`);
			await see(a, "PAL-ready");
			const agent = await until(a, "binding", () =>
				read(
					"SELECT a.* FROM agents a JOIN bindings b ON a.id=b.agent_id AND a.generation=b.generation WHERE a.session_id=? AND b.address=?",
					id,
					a,
				),
			);
			assert.equal(get(a).labels["pi.session"], id);
			assert.equal(get(a).status.app, "pi");
			const file = String(agent.session_file);
			const entries = () =>
				readFileSync(file, "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line));
			assert.equal(entries()[0].id, id);
			return {
				a,
				id,
				agent: String(agent.id),
				parent: agent.parent_id,
				entries,
				count: () => calls.filter((body) => body.includes(`seed-${id}`)).length,
			};
		}
		async function launch(parent?: string, flags: string[] = [], managed = false) {
			const id = randomUUID();
			return ready(run(id, parent, flags, managed), id);
		}
		const finish = async (a: string) => {
			await until(a, "exit", () => get(a).state === "finished");
			return get(a);
		};
		const quit = async (a: string) => {
			send(a, "/quit");
			assert.equal((await finish(a)).exit_code, 0);
		};
		const start = async (a: string, worker: string, key: string, options = "") => {
			const terminal = read("SELECT address FROM bindings WHERE agent_id=? ORDER BY generation DESC", worker)?.address;
			send(a, `/pal task start --terminal ${terminal} --key ${key} --ack manual ${options}`);
			const row = await until(a, key, () => read("SELECT id FROM tasks WHERE worker_id=? AND key=?", worker, key));
			await see(a, String(row.id));
			return String(row.id);
		};
		const report = async (a: string, task: string, retry = false) => {
			send(
				a,
				`/pal report ${retry ? "" : `--task ${task} `}--key attempt --status completed --file report.txt${retry ? " --json" : ""}`,
			);
			const row = await until(a, "report", () =>
				read("SELECT m.id FROM messages m JOIN reports r ON r.id=m.report_id WHERE r.task_id=?", task),
			);
			await see(a, retry ? `"messageId":"${row.id}"` : String(row.id));
			return String(row.id);
		};
		const state = (id: string) => read("SELECT state FROM messages WHERE id=?", id)?.state;
		const p = await launch(),
			w = await launch(p.a, ["--outlive-parent"]),
			g = await launch(w.a);
		assert.equal(w.parent, p.agent);
		assert.equal(g.parent, w.agent);
		exec(
			"expect",
			"-c",
			`set timeout 5; spawn hc attach ${g.a}; expect {\n PAL-ready {send -- "\\034"}\n timeout {exit 1}\n eof {exit 2}\n}; expect eof; exit [lindex [wait] 3]`,
		);
		assert.equal(get(g.a).state, "live");
		const online = await report(w.a, await start(p.a, w.agent, "quiet"));
		await until(p.a, "notification", () => state(online) === "delivered");
		await see(p.a, online);
		assert.equal(p.count(), 1);
		const wake = await start(p.a, w.agent, "wake", "--wake-parent");
		const id = await report(w.a, wake);
		await until(p.a, "wake", () => state(id) === "delivered" && p.count() === 2);
		assert.equal(await report(w.a, wake, true), id);
		const second = await report(w.a, await start(p.a, w.agent, "another", "--wake-parent"));
		await until(p.a, "second wake", () => state(second) === "delivered" && p.count() === 3);
		for (const message of [id, second])
			assert(calls.some((body) => body.includes(`seed-${p.id}`) && body.includes(message)));
		const offline = await start(p.a, w.agent, "offline");
		await quit(p.a);
		const pending = await report(w.a, offline);
		assert.equal(state(pending), "pending");
		await quit(w.a);
		assert.equal((await finish(g.a)).die_with_parent, true);
		const reopened = await ready(run(p.id), p.id, false);
		await until(reopened.a, "offline delivery", () => state(pending) === "delivered");
		send(reopened.a, `/pal inbox open ${pending}`);
		await see(reopened.a, "snapshot-from-worker");
		send(reopened.a, `/pal ack ${pending}`);
		await see(reopened.a, "acknowledged");
		assert.equal(state(pending), "acknowledged");
		await quit(reopened.a);
		const owner = await ready(run(p.id), p.id, false);
		assert(!screen(owner.a).includes(pending));
		assert.equal(owner.count(), 3);
		const keepId = randomUUID();
		const keep = run(keepId, owner.a, ["--keep"], true);
		assert.equal((await finish(keep)).exit_code, 1);
		await see(keep, "CONFLICT");
		assert(!read("SELECT 1 FROM managed WHERE session_id=?", keepId));
		for (const mode of ["detect", "resume", "continue"]) {
			const worker = await launch(owner.a, [], true);
			const task = await start(owner.a, worker.agent, mode, `--recovery ${mode}`);
			send(worker.a, "/crash");
			assert.equal((await finish(worker.a)).exit_code, 1);
			send(owner.a, `/pal recover ${worker.agent} --apply`);
			if (mode === "detect") {
				await see(owner.a, "detect only: finished");
				assert.equal(read("SELECT generation FROM agents WHERE id=?", worker.agent)?.generation, 1);
				continue;
			}
			const next = await until(owner.a, mode, () =>
				read("SELECT address FROM bindings WHERE agent_id=? AND generation=2", worker.agent),
			);
			const resumed = await ready(String(next.address), worker.id, false);
			assert.equal(get(resumed.a).parent, owner.a);
			assert.equal(read("SELECT state FROM tasks WHERE id=? AND generation=2", task)?.state, "running");
			if (mode === "continue")
				await until(
					resumed.a,
					"continuation",
					() => resumed.entries().filter((e) => e.message?.role === "assistant").length === 2,
				);
			await quit(resumed.a);
			assert.equal(resumed.count(), mode === "resume" ? 1 : 2);
		}
		await quit(owner.a);
		for (const message of [online, id, second, pending])
			assert.equal(owner.entries().filter((e) => (e.data ?? e.details)?.messageId === message).length, 1);
		assert.equal(owner.count(), 3);
	});
