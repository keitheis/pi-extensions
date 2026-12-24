import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Backend, Terminal } from "./backend.ts";

const execute = promisify(execFile);
const local = (address: unknown): address is string => typeof address === "string" && /^t[0-9a-z]+$/.test(address);

async function request(...args: string[]) {
	try {
		const { stdout } = await execute("hc", [...args, "--json"], { timeout: 1500 });
		return JSON.parse(stdout);
	} catch {
		return undefined;
	}
}

async function inspect(address: string): Promise<Terminal | undefined> {
	if (!local(address)) return;
	const item = await request("get", address);
	if (
		item?.address !== address ||
		!Number.isSafeInteger(item.created_ms) ||
		item.created_ms <= 0 ||
		!Number.isSafeInteger(item.pid) ||
		item.pid <= 0 ||
		(item.state !== "live" && item.state !== "finished") ||
		(item.parent != null && !local(item.parent))
	)
		return;
	const session = item.labels?.["pi.session"];
	const piSession = item.status?.app === "pi" ? (typeof session === "string" ? session : undefined) : null;
	return {
		address,
		created: item.created_ms,
		pid: item.pid,
		parent: item.parent ?? undefined,
		state: item.state,
		piSession,
	};
}

export const hc: Backend = {
	inspect,
	async list() {
		const result = await request("ls");
		if (!Array.isArray(result?.terminals)) throw new Error("Cannot inspect HC terminals");
		const terminals: Terminal[] = [];
		for (const item of result.terminals) {
			if (!local(item?.address)) continue;
			const terminal = await inspect(item.address);
			if (!terminal) throw new Error("Incomplete HC inspection");
			terminals.push(terminal);
		}
		return terminals;
	},
};
