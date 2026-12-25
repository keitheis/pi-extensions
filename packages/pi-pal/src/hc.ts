import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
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
	const argv: unknown[] = Array.isArray(item.argv) ? item.argv : [];
	const managed = argv.some(
		(v, i) => typeof v === "string" && /(^|\/)pi-pal(\.mjs)?$/.test(v) && argv[i + 1] === "run",
	);
	const index = argv.findIndex((v) => v === "--session" || v === "--session-id");
	const arg = index < 0 ? argv.find((v) => typeof v === "string" && /^--session(-id)?=/.test(v)) : argv[index + 1];
	const piSession = item.status?.app === "pi" ? (typeof session === "string" ? session : undefined) : null;
	return {
		address,
		created: item.created_ms,
		pid: item.pid,
		parent: item.parent ?? undefined,
		state: item.state,
		piSession,
		sessionLabel: typeof session === "string" ? session : undefined,
		keep: item.keep,
		cwd: item.cwd,
		reason: item.reason,
		exitCode: item.exit_code,
		watchdog: argv.some((v) => typeof v === "string" && /(^|\/)pi-watchd$/.test(v)) || item.name?.startsWith("watch-"),
		sessionArg: !managed && typeof arg === "string" ? arg.replace(/^--session(-id)?=/, "") : undefined,
	};
}

export const hc = {
	inspect,
	async label(address: string, sessionId: string) {
		await execute("hc", ["label", address, `pi.session=${sessionId}`], { timeout: 1500 });
	},
	async launchResume({
		parent,
		profileDir,
		cwd,
		sessionId,
		intent,
	}: Parameters<NonNullable<Backend["launchResume"]>>[0]) {
		try {
			const bin = fileURLToPath(new URL("../bin/pi-pal.mjs", import.meta.url));
			const { stdout } = await execute(
				"hc",
				[
					"run",
					"--bg",
					"--json",
					"--parent",
					parent,
					"--cwd",
					cwd,
					"--",
					"/usr/bin/env",
					`PI_CODING_AGENT_DIR=${profileDir}`,
					process.execPath,
					bin,
					"run",
					"--session",
					sessionId,
					"--intent",
					intent,
				],
				{ timeout: 5000 },
			);
			const address = JSON.parse(stdout)?.address;
			return local(address) ? address : undefined;
		} catch {
			return;
		}
	},
	async list() {
		const result = await request("ls");
		if (!Array.isArray(result?.terminals)) throw new Error("Cannot inspect HC terminals");
		const terminals: Terminal[] = [];
		for (const item of result.terminals) {
			if (typeof item?.address === "string" && item.address.includes("/")) continue;
			if (!local(item?.address)) throw new Error("Invalid HC address");
			const terminal = await inspect(item.address);
			if (!terminal) throw new Error("Incomplete HC inspection");
			terminals.push(terminal);
		}
		return terminals;
	},
} satisfies Backend;
