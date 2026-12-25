import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

test("installed tarball supports Pi, Node, TypeScript and the local bin without global installation", async (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "pal package "));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const prefix = join(cwd, "global");
	const env = { ...process.env, npm_config_prefix: prefix };
	const tgz = execFileSync("npm", ["pack", "--silent", "--pack-destination", cwd], { encoding: "utf8", env })
		.trim()
		.split("\n")
		.at(-1);
	writeFileSync(join(cwd, "package.json"), "{}");
	execFileSync("npm", ["install", "--prefix", cwd, "--offline", "--ignore-scripts", "--legacy-peer-deps", `./${tgz}`], {
		cwd,
		env,
	});
	assert.equal(existsSync(prefix), false);
	const pkg = join(cwd, "node_modules/@keitheis/pi-pal");
	const bin = join(cwd, "node_modules/.bin/pi-pal");
	assert.match(execFileSync(bin, ["--help"], { cwd, encoding: "utf8" }), /Usage: pi-pal/);
	const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
	for (const flags of [[], ["--no-experimental-sqlite"]])
		execFileSync(
			process.execPath,
			[
				...flags,
				"--eval",
				`
 import assert from 'node:assert/strict';
 import {dirname} from 'node:path';
 import {createBashTool, discoverAndLoadExtensions} from '${import.meta.resolve("@earendil-works/pi-coding-agent")}';
 process.env.PATH=dirname(process.execPath);
 const loaded=await discoverAndLoadExtensions([process.argv[1]],'.','.');
 assert.deepEqual(loaded.errors,[]);
 if(${flags.length === 0}) {
   const result=await createBashTool(process.cwd()).execute('help',{command:'pi-pal --help'});
   assert.match(result.content[0].text,/Usage: pi-pal/);
 }
 const warnings=[];
 for(const handler of loaded.extensions[0].handlers.get('session_start'))await handler({}, {ui:{notify:(msg)=>warnings.push(msg)}});
 if(${flags.length === 0})assert.deepEqual(warnings,[]);else assert.match(warnings.join(' '),/disabled.*SQLite/i);
 `,
				join(pkg, manifest.pi.extensions[0]),
			],
			{ cwd },
		);
	const source = `import {openPal} from '@keitheis/pi-pal'; (await openPal({profileDir:'.'})).close();`;
	writeFileSync(join(cwd, "use.mts"), source);
	execFileSync(
		join(import.meta.dirname, "../../../node_modules/.bin/tsc"),
		["--noEmit", "--strict", "--module", "nodenext", "use.mts"],
		{ cwd },
	);
	const run = (code: string, ...args: string[]) => execFileSync(process.execPath, [...args, "--eval", code], { cwd });
	run(source);
	run(
		`import assert from 'node:assert/strict'; import {openPal} from '@keitheis/pi-pal'; await assert.rejects(openPal({profileDir:'.'}),{code:'SQLITE_UNAVAILABLE'})`,
		"--no-experimental-sqlite",
	);
	const db = new DatabaseSync(join(cwd, "pi-pal/state.sqlite"));
	db.exec("PRAGMA user_version=0");
	run(
		`import assert from 'node:assert/strict'; import {openPal} from '@keitheis/pi-pal'; await assert.rejects(openPal({profileDir:'.'}),{code:'SCHEMA'})`,
	);
	assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 0);
	db.close();
});
