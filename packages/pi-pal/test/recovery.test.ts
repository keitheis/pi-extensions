import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Backend, Terminal } from "../src/backend.ts";
import { daemon } from "../src/daemon.ts";
import { recover } from "../src/recovery.ts";
import { tasks } from "../src/tasks.ts";
import { pair } from "./pair.ts";

test("plain HC is detect-only, even when wake is authorized", async (t) => {
	const { parent, worker, start, store, backend, owner } = await pair(t);
	for (const recovery of ["continue", "resume"])
		await assert.rejects(start(recovery, { recovery, wakeParent: true }), { code: "UNSUPPORTED" });
	await start("detect");
	assert.equal(parent.list()[0].recovery, "detect");
	assert.match((await recover(store, backend, worker.agentId, true, owner)).reason, /detect/);
});

async function managed(t: TestContext) {
	const p = await pair(t),
		dir = p.store.profileDir,
		id = randomUUID(),
		launcher = join(dir, "trusted pi"),
		file = p.file(id);
	const src = (s: string) => JSON.stringify(new URL(`../src/${s}.ts`, import.meta.url).href);
	const owner = p.terminals.get("t1");
	assert.ok(owner);
	Object.assign(owner, { piSession: "owner", keep: false });

	const fixture = join(dir, "fixture.mjs");
	writeFileSync(
		fixture,
		`import {hc} from ${src("hc")};
 const current={address:process.env.HC_TERMINAL_ID,parent:'t1',pid:process.env.PI_PAL_INTENT?process.ppid:process.pid,created:10,state:'live',keep:false,piSession:'${id}',cwd:process.cwd()};
 const all=[${JSON.stringify(owner)},current,...JSON.parse(process.env.PREVIOUS)];
 hc.inspect=async a=>all.find(x=>x.address===a); hc.list=async()=>all; hc.label=async()=>{if(current.address==='tx')throw Error('timeout');if(current.address==='t0'){process.kill(process.pid,'SIGKILL')}};`,
	);
	writeFileSync(
		launcher,
		`#!${process.execPath}
(async()=>{await import('${fixture}');const {observe}=await import(${src("observe")});
 const fs=await import('node:fs');const file='${file}';
 if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({type:'session',id:'${id}'})+'\\n');
 fs.appendFileSync('${dir}/opens',process.pid+'\\n');
 const events={};observe({on:(k,v)=>events[k]=v,getThinkingLevel:()=>"high",sendUserMessage:()=>fs.appendFileSync('${dir}/prompts','1')});
 const ctx={cwd:process.cwd(),model:{provider:'mock',id:'pi'},isIdle:()=>true,sessionManager:{getSessionId:()=>'${id}',getSessionFile:()=>file,getLeafId:()=>null},ui:{notify:console.error}};
 for(const reason of ['startup','reload']) {await events.session_start({reason},ctx);if(reason==='startup')await events.session_shutdown({reason:'reload'},ctx)}
 fs.writeFileSync('${dir}/ready'+process.env.HC_TERMINAL_ID,String(process.pid));setInterval(()=>{},1000)})();`,
		{ mode: 0o700 },
	);
	writeFileSync(join(dir, "pi-pal/launcher.json"), JSON.stringify({ launcher, exclusive: true }), { mode: 0o600 });
	const args = ["run", "--session", id, "--", launcher, "--model", "mock/pi", "--thinking", "high"];
	const spec: string[][] = [];
	const backend: Backend = {
		...p.backend,
		launchResume: async (s) => {
			spec.push(["run", "--session", id, "--intent", s.intent]);
			return undefined;
		},
	};
	function run(address: string, argv = args) {
		const child = spawn(
			process.execPath,
			[
				"--eval",
				`import '${fixture}';import {command} from ${src("command")};const r=await command(${JSON.stringify(argv)},{profileDir:'${dir}'});console.error(r.text);process.exitCode=r.code`,
			],
			{
				env: {
					...process.env,
					PI_CODING_AGENT_DIR: dir,
					HC_TERMINAL_ID: address,
					PREVIOUS: JSON.stringify([...p.terminals.values()].filter((x) => x.state === "finished")),
				},
				stdio: ["ignore", "ignore", "pipe"],
			},
		);
		let log = "";
		child.stderr.on("data", (s) => (log += s));
		const done = once(child, "exit");
		const marker = join(dir, `ready${address}`);
		let piPid: number | undefined;
		t.after(() => {
			if (child.exitCode === null && !child.signalCode) {
				if (piPid) process.kill(piPid, "SIGKILL");
				child.kill("SIGKILL");
			}
		});
		async function ready() {
			for (let n = 0; n < 300 && !existsSync(marker) && child.exitCode === null; n++) await sleep(10);
			assert.ok(existsSync(marker), log);
			piPid = Number(readFileSync(marker));
			return piPid;
		}
		return { done, ready, child, log: () => log };
	}
	const text = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
	return { ...p, backend, spec, run, args, id, text };
}

async function crashed(t: TestContext, mode: "resume" | "continue") {
	const p = await managed(t);
	const proc = p.run("t3");
	const pid = await proc.ready();
	const worker = p.store.write((db) => db.prepare("SELECT id FROM agents WHERE session_id=?").get(p.id));
	assert.ok(worker, proc.log());
	const agent = String(worker.id);
	const old: Terminal = {
		address: "t3",
		state: "live",
		pid: Number(proc.child.pid),
		created: 10,
		parent: "t1",
		piSession: p.id,
		keep: false,
		cwd: process.cwd(),
	};
	p.terminals.set("t3", old);
	const { taskId } = await p.parent.startTask(agent, "managed", { recovery: mode });
	process.kill(pid, "SIGKILL");
	await proc.done;
	Object.assign(old, { state: "finished", reason: "exited", exitCode: 1 });
	return { ...p, agent, old, taskId, plan: (apply = true) => recover(p.store, p.backend, agent, apply, p.owner) };
}

for (const mode of ["resume", "continue"] as const)
	test(`${mode}: lost HC response and reload cannot launch or prompt twice`, async (t) => {
		const p = await crashed(t, mode);
		await p.plan(false);
		assert.equal(p.spec.length, 0);
		await daemon(p.store, p.backend, false, AbortSignal.timeout(20));
		assert.equal(p.spec.length, 0);
		await Promise.all([daemon(p.store, p.backend, true, AbortSignal.timeout(20)), p.plan()]);
		await p.plan();
		assert.equal(p.spec.length, 1);
		const restart = p.run("t4", p.spec[0]);
		await restart.ready();
		await sleep(200);
		const row = p.parent.list()[0];
		assert.equal(row.generation, 2, restart.log());
		assert.equal(row.state, "running");
		assert.equal(p.text("prompts"), mode === "resume" ? "" : "1");
	});

test("stop, parent loss, stale shell, keep, duplicate, cwd drift, missing exit proof and cancellation fence launch", async (t) => {
	const p = await crashed(t, "continue"),
		parent = p.terminals.get("t1"),
		other = p.terminals.get("t2");
	assert.ok(parent && other);
	for (const [target, change] of [
		[p.old, { reason: "killed" }],
		[parent, { state: "finished" }],
		[parent, { piSession: null }],
		[p.old, { keep: true }],
		[p.old, { cwd: "/" }],
		[p.old, { reason: undefined }],
		[other, { watchdog: true }],
	] as const) {
		p.terminals.set(target.address, { ...target, ...change });
		await p.plan();
		p.terminals.set(target.address, target);
	}
	assert.match((await p.plan(false)).reason, /Eligible/);
	await p.parent.cancel(p.taskId);
	await p.plan();
	assert.equal(p.spec.length, 0);
});

test("label failure before spawn does not block a verified retry", async (t) => {
	const p = await managed(t);
	assert.notEqual((await p.run("tx").done)[0], 0);
	await p.run("t3").ready();
});
test("launcher that never starts does not block a retry after it is repaired", async (t) => {
	const p = await managed(t);
	const launcher = p.args[4],
		source = readFileSync(launcher, "utf8");
	writeFileSync(launcher, "#!/missing/node\n");
	assert.notEqual((await p.run("t3").done)[0], 0);
	writeFileSync(launcher, source);
	await p.run("t4").ready();
});
test("scheduler survives transient HC errors", async (t) => {
	const p = await crashed(t, "resume");
	await daemon(
		p.store,
		{
			...p.backend,
			list: async () => {
				throw Error("offline");
			},
		},
		true,
		AbortSignal.timeout(20),
	);
	assert.equal(p.spec.length, 0);
	await daemon(p.store, p.backend, true, AbortSignal.timeout(20));
	assert.equal(p.spec.length, 1);
});
test("crash between durable reservation and child PID publication remains unresolved", async (t) => {
	const p = await managed(t);
	assert.equal((await p.run("t0").done)[1], "SIGKILL");
	assert.notEqual((await p.run("t4").done)[0], 0);
	assert.equal(p.text("opens"), "");
});
test("unknown launcher, prompt args, and two racing launchers cannot open a second writer; takeover needs both deaths", async (t) => {
	const p = await managed(t);
	for (const bad of [[...p.args, "prompt"], p.args.map((x) => (x.endsWith("trusted pi") ? process.execPath : x))])
		assert.notEqual((await p.run("t9", bad).done)[0], 0);
	const a = p.run("t3"),
		b = p.run("t4");
	const winner = await Promise.race([
		a.done.then(() => b),
		b.done.then(() => a),
		sleep(6000, undefined, { ref: false }).then(() => assert.fail("both launchers stayed alive")),
	]);
	const pid = await winner.ready();
	winner.child.kill("SIGKILL");
	await winner.done;
	assert.notEqual((await p.run("t5").done)[0], 0);
	assert.equal(p.text("opens").trim(), String(pid));
	process.kill(pid, "SIGKILL");
	await sleep(100);
	const next = p.run("t6");
	await next.ready();
	assert.equal(
		p.store.write((db) => db.prepare("SELECT generation FROM agents WHERE session_id=?").get(p.id)?.generation),
		2,
		next.log(),
	);
	assert.notEqual((await p.run("t7").done)[0], 0);
	assert.equal(p.text("opens").trim().split("\n").length, 2);
});

test("duplicate HC session permanently fences automatic recovery", async (t) => {
	const p = await crashed(t, "resume");
	p.terminals.set("t8", { ...p.old, address: "t8", state: "live" });
	await p.plan();
	p.terminals.delete("t8");
	await p.plan();
	assert.equal(p.spec.length, 0);
});
test("completion during a pending recovery cancels the handoff", async (t) => {
	const p = await crashed(t, "continue");
	await p.plan();
	assert.equal(p.parent.list()[0].state, "interrupted");
	const original = tasks(p.store, { agentId: p.agent, generation: 1 }, p.backend);
	assert.equal((await original.report(p.taskId, "done", "completed", "ok")).late, false);
	assert.equal(p.parent.list()[0].state, "completed");
	assert.notEqual((await p.run("t4", p.spec[0]).done)[0], 0);
	assert.equal(p.text("opens").trim().split("\n").length, 1);
});

test("cancellation after a lost launch response prevents Pi startup", async (t) => {
	const p = await crashed(t, "continue");
	await p.plan();
	await p.parent.cancel(p.taskId);
	assert.notEqual((await p.run("t4", p.spec[0]).done)[0], 0);
	assert.equal(p.text("opens").trim().split("\n").length, 1);
	await p.run("t5").ready();
});

test("bypass binding after intent prevents a continuation", async (t) => {
	const p = await crashed(t, "continue");
	await p.plan();
	assert.equal(p.spec.length, 1);
	await assert.rejects(p.bind(p.id, "t8", "t1"));
	assert.notEqual((await p.run("t4", p.spec[0]).done)[0], 0);
	assert.equal(p.text("prompts"), "");
	await p.parent.cancel(p.taskId);
	const manual = p.run("t5");
	await manual.ready();
	assert.equal(
		p.store.write((db) => db.prepare("SELECT generation FROM agents WHERE id=?").get(p.agent)?.generation),
		2,
		manual.log(),
	);
});
