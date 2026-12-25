import { parseArgs } from "node:util";
import { openPal, PalError, type PalOptions, type Policy } from "./api.ts";

const help = `Usage: pi-pal <command> [--json] (or /pal <command>)
  status | tree | inbox | inbox open <messageId> | ack <messageId>
  task start --agent <id>|--terminal <address> --key <assignment> [--ack auto|manual] [--wake-parent] [--recovery detect|resume|continue]
  recover <agentId> [--apply]
  CLI only: daemon run [--apply]
  CLI only: run --session <uuid> -- <absolute-launcher> --model <provider/id> --thinking <level>
  Trust: private <profile>/pi-pal/launcher.json {"launcher":"/absolute/path","exclusive":true}
  task cancel <taskId> | task unblock <taskId>
  report [--task <id>] --key <attempt> --status completed|blocked --file <path>
Without --task, report uses this session's active task, or else its latest one.
--terminal waits up to 60s for a new Pi to register.
Use the bound Pi session. Only /pal inbox open records a branch for auto-ack.`;
class Usage extends Error {}
function usage(): never {
	throw new Usage(help);
}
function options(args: string[], names: string[]) {
	const spec: Record<string, { type: "boolean" | "string" }> = {};
	for (const name of names) spec[name] = { type: name === "wake-parent" ? "boolean" : "string" };
	try {
		const { values, tokens } = parseArgs({ args, options: spec, tokens: true });
		if (tokens.length !== Object.keys(values).length || Object.values(values).some((v) => !v)) usage();
		return values;
	} catch {
		return usage();
	}
}
function parse(args: string[]): (pal: Awaited<ReturnType<typeof openPal>>) => Promise<unknown> {
	const [cmd, sub, id] = args;
	if ((args.length === 2 || (args.length === 3 && id === "--apply")) && sub && !sub.startsWith("-")) {
		if (cmd === "recover") return (pal) => pal.recover(sub, id === "--apply");
		if (cmd === "daemon" && sub === "run")
			return async (pal) => {
				const ctrl = new AbortController(),
					stop = () => ctrl.abort();
				process.on("SIGINT", stop);
				process.on("SIGTERM", stop);
				try {
					return await pal.daemon(ctrl.signal, id === "--apply");
				} finally {
					process.off("SIGINT", stop);
					process.off("SIGTERM", stop);
				}
			};
	}
	if (cmd === "run" && sub === "--session" && id) {
		if (args[3] === "--intent" && args.length === 5 && args[4]) return (pal) => pal.run(id, [], args[4]);
		if (args[3] === "--" && args.length === 9) return (pal) => pal.run(id, args.slice(4));
	}
	if (args.length === 1) {
		if (cmd === "status") return (pal) => pal.status();
		if (cmd === "tree") return (pal) => pal.tree();
		if (cmd === "inbox") return (pal) => pal.inbox();
	}
	if (cmd === "ack" && sub && args.length === 2) return (pal) => pal.ack(sub);
	if (args.length === 3 && id) {
		if (cmd === "inbox" && sub === "open") return (pal) => pal.openMessage(id);
		if (cmd === "task" && sub === "cancel") return (pal) => pal.cancel(id);
		if (cmd === "task" && sub === "unblock") return (pal) => pal.unblock(id);
	}
	if (cmd === "task" && sub === "start") {
		const {
			agent,
			terminal,
			key,
			ack,
			recovery,
			"wake-parent": wake,
		} = options(args.slice(2), ["agent", "terminal", "key", "ack", "recovery", "wake-parent"]);
		if (
			(agent === undefined) === (terminal === undefined) ||
			(recovery !== undefined && recovery !== "detect" && recovery !== "resume" && recovery !== "continue") ||
			typeof key !== "string" ||
			(ack !== undefined && ack !== "manual" && ack !== "auto")
		)
			usage();
		const policy: Policy = { ack, recovery, wakeParent: wake === true };
		if (typeof terminal === "string") return (pal) => pal.startTaskAt(terminal, key, policy);
		return (pal) => pal.startTask(String(agent), key, policy);
	}
	if (cmd === "report") {
		const { task, key, status, file } = options(args.slice(1), ["task", "key", "status", "file"]);
		if (
			(task !== undefined && typeof task !== "string") ||
			typeof key !== "string" ||
			typeof file !== "string" ||
			(status !== "completed" && status !== "blocked")
		)
			usage();
		return (pal) => pal.reportFile(task, key, status, file);
	}
	return usage();
}
export async function command(argv: string[], config: PalOptions) {
	const json = argv.includes("--json");
	const output = (value: unknown) => JSON.stringify(value, null, json ? undefined : 2);
	try {
		const args = argv.filter((v) => v !== "--json");
		if (!args.length || (args.length === 1 && ["--help", "-h", "help"].includes(args[0])))
			return { code: 0, text: json ? output({ help }) : help };
		if (config.sessionManager && (args[0] === "run" || args[0] === "daemon")) usage();
		const execute = parse(args);
		const pal = await openPal(config);
		try {
			return { code: 0, text: output(await execute(pal)) };
		} finally {
			pal.close();
		}
	} catch (error) {
		const { code, message } =
			error instanceof PalError
				? error
				: error instanceof Usage
					? { code: "USAGE", message: help }
					: { code: "STORAGE", message: "Pi Agent Link operation failed" };
		return { code: code === "USAGE" ? 2 : 1, text: json ? output({ code, message }) : `${code}: ${message}` };
	}
}
