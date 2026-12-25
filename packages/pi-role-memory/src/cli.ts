import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { persisted } from "./binding.ts";
import { Jobs } from "./jobs.ts";
import { Store } from "./store.ts";

try {
	const [cmd, task, key, ...extra] = process.argv.slice(2);
	if (cmd !== "checkpoint" || !task || !key || extra.length)
		throw Error("Usage: pi-role-memory checkpoint <taskId> <eventKey>");
	const { PI_CODING_AGENT_DIR: dir, PI_SESSION_ID: session, PI_SESSION_FILE: file } = process.env;
	const profile = dir?.replace(/^~\//, `${homedir()}/`) || join(homedir(), ".pi", "agent");
	const role = session && persisted(file, profile, session);
	if (!role) throw Error("Persisted session binding required");
	const store = new Store(profile, role);
	const data = JSON.parse(readFileSync(0, "utf8"));
	const id = new Jobs(store).checkpoint(task, key, data);
	store.db.close();
	console.log(JSON.stringify({ id }));
} catch (e) {
	console.error("Memory checkpoint missing:", e instanceof SyntaxError ? "invalid JSON" : String(e));
	process.exitCode = 1;
}
