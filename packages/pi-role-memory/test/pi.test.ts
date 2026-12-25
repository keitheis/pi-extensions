import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { Store } from "../src/store.ts";

test("Pi CLI: correction survives a model and session change, not an unbound session", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-role-"));
	const calls: string[] = [];
	const background: string[] = [];
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		const { messages, model } = JSON.parse(body);
		calls.push(JSON.stringify(messages));
		const save = messages.at(-1).content[0]?.text === "Worker 失聯先查原程序";
		const isReview =
			messages[0].content.includes("Perform task review") || messages[0].content.includes("Perform weekly review");
		if (isReview) background.push(model);
		const delta = isReview
			? {
					content: JSON.stringify({
						proposals:
							model === "one"
								? [{ kind: "lesson", scope: {}, content: "Check target", reason: "review", refs: ["PR-42@abc"] }]
								: [],
					}),
				}
			: save
				? {
						tool_calls: [
							{
								index: 0,
								id: "call_1",
								type: "function",
								function: {
									name: "role_memory_save",
									arguments: JSON.stringify({
										kind: "lesson",
										content: "Worker offline: inspect original process first",
										scope: {},
										refs: ["current"],
										trigger: "correction",
										reason: "avoid duplicate dispatch",
									}),
								},
							},
						],
					}
				: { content: JSON.stringify(messages).includes("inspect original process") ? "check process" : "no advice" };
		res.writeHead(200, { "content-type": "text/event-stream" });
		for (const [part, finish] of [
			[{ role: "assistant", ...delta }, null],
			[{}, save ? "tool_calls" : "stop"],
		])
			res.write(
				`data: ${JSON.stringify({ id: "fake", model, choices: [{ index: 0, delta: part, finish_reason: finish }] })}\n\n`,
			);
		res.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	const addr = server.address();
	assert.ok(addr && typeof addr !== "string");
	writeFileSync(
		join(root, "models.json"),
		JSON.stringify({
			providers: {
				controlled: {
					baseUrl: `http://127.0.0.1:${addr.port}/v1`,
					api: "openai-completions",
					apiKey: "fake",
					models: [{ id: "one" }, { id: "two" }],
				},
			},
		}),
	);
	const config: Record<string, string> = {};
	const run = async (prompt: string, ...args: string[]) => {
		const p = promisify(execFile)(
			process.execPath,
			[
				join(import.meta.dirname, "../../../node_modules/@earendil-works/pi-coding-agent/dist/cli.js"),
				"-ne",
				"-ns",
				"-e",
				join(import.meta.dirname, "../src/index.ts"),
				"-p",
				"--model",
				`controlled/${prompt === "Worker 失聯先查原程序" ? "one" : "two"}`,
				...args,
				prompt,
			],
			{
				cwd: root,
				timeout: 15000,
				env: { PATH: process.env.PATH, HOME: root, PI_CODING_AGENT_DIR: root, PI_SKIP_VERSION_CHECK: "1", ...config },
			},
		);
		p.child.stdin?.end();
		return p;
	};
	const role = ["--memory-role", "lead"];
	assert.match((await run("offline")).stdout, /no advice/);
	assert.ok(!existsSync(join(root, "pi-role-memory")));
	const relay = join(root, "relay.ts");
	writeFileSync(
		relay,
		`export default function(pi){
 let sent=false;
 pi.on("agent_before_settle",e=>{
 if(sent)return;
 sent=true;
 return {entries:[...e.entries,{type:"custom_message",customType:"report",content:"Worker 失聯先查原程序",display:false}],continue:true};
 });
 }`,
	);
	await run("handle T1", ...role, "-e", relay);
	assert.match(calls.at(-1) ?? "", /Current input required/);
	const saved = await run("Worker 失聯先查原程序", ...role);
	assert.match(saved.stdout, /check process/, saved.stderr + calls.at(-1)?.slice(-500));
	const db = new Store(root, "lead");
	const [memory] = db.search("Worker");
	assert.equal(memory.verification, "observed");
	assert.match((await run("offline project=sk-0000000000000000 phase=review", ...role)).stdout, /check process/);
	const injection = db.db
		.prepare("SELECT detail FROM observations WHERE kind='injection' ORDER BY rowid DESC LIMIT 1")
		.get();
	assert.match(String(injection?.detail), /review/);
	assert.doesNotMatch(String(injection?.detail), /sk-0000000000000000/);
	assert.ok(calls.at(-1)?.includes(memory.refs[0]));
	assert.match((await run("offline")).stdout, /no advice/);
	const sessions = join(root, "sessions");
	const file = readdirSync(sessions, { recursive: true, encoding: "utf8" }).find((f) =>
		f.includes(memory.refs[0].split(":")[0]),
	);
	assert.ok(file);
	await run("offline", "--fork", join(sessions, file));
	assert.doesNotMatch(calls.at(-1) ?? "", /Role: lead/);
	await run("offline", "--session", join(sessions, file));
	assert.match(calls.at(-1) ?? "", /Role: lead/);
	const checkpoint = (summary: string) =>
		execFileSync(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "checkpoint", "task", "report"], {
			env: {
				PI_CODING_AGENT_DIR: root,
				PI_SESSION_FILE: join(sessions, file),
				PI_SESSION_ID: memory.refs[0].split(":")[0],
			},
			encoding: "utf8",
			input: JSON.stringify({ summary, sourceRefs: ["PR-42@abc"] }),
			stdio: "pipe",
		});
	db.db.exec("BEGIN IMMEDIATE");
	try {
		assert.throws(() => checkpoint("reviewed"), /locked/);
		const locked = await run("offline", ...role);
		assert.match(locked.stdout, /check process/);
		assert.match(locked.stderr, /locked/);
	} finally {
		db.db.exec("ROLLBACK");
	}
	const id = JSON.parse(checkpoint("reviewed")).id;
	assert.equal(JSON.parse(checkpoint("reviewed")).id, id);
	assert.throws(() => checkpoint("different"), /conflict/);
	config.PI_RMEM_TASK = "controlled/one";
	config.PI_RMEM_WEEKLY = "controlled/two";
	await run("offline", ...role);
	await run("offline", ...role);
	assert.deepEqual(
		background,
		["one", "two"],
		JSON.stringify(db.db.prepare("select trigger,state,error from memory_events").all()),
	);
	assert.equal(db.search("target").length, 1);
	assert.equal(db.db.prepare("SELECT state FROM memory_events WHERE id=?").get(id)?.state, "done");
	db.update(memory.id, 1, { ...memory, status: "withdrawn" }, "operator");
	assert.match((await run("offline", ...role)).stdout, /no advice/);
	db.db.exec("PRAGMA user_version=2");
	const unavailable = await run("offline", ...role);
	assert.match(unavailable.stderr, /Unsupported memory schema/);
	assert.match(unavailable.stdout, /no advice/);
	assert.equal(db.db.prepare("PRAGMA user_version").get()?.user_version, 2);
});
